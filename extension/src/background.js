'use strict';

// Service worker (Chrome/Edge) / script de background (Firefox). Orquestra:
// recebe o artigo extraído pelo content script, chama o backend configurado
// nas opções, guarda o resultado por aba e pinta o badge do ícone.
/* global importScripts, FactAIBrowserAPI, browser, chrome */

if (typeof importScripts === 'function' && typeof FactAIBrowserAPI === 'undefined') {
  importScripts('browserApi.js');
}

const BADGE_COLORS = {
  green: '#2fae60',
  yellow: '#e0a100',
  red: '#d64545',
  not_news: '#9aa0a6',
};
const BADGE_TEXT = { green: 'OK', yellow: '!', red: 'X', not_news: '–' };

const FETCH_TIMEOUT_MS = 15000;

// Estado em memória: resultado da última análise por aba. Perdido se o
// service worker for encerrado pelo navegador (normal no MV3) — o popup
// pede uma reanálise automaticamente quando não encontra nada em cache.
const resultsByTab = new Map();

// Abas com uma análise em andamento agora mesmo (chamada ao backend ainda
// não voltou). Sem isso, abrir o popup logo depois de carregar a página —
// ou enquanto o backend está "acordando" num plano gratuito do Render, que
// pode levar dezenas de segundos — mostra "nenhuma análise ainda" como se
// nada estivesse acontecendo, quando na verdade só está demorando. Com
// isso, o popup consegue mostrar "Analisando…" de verdade nesse caso.
const pendingByTab = new Set();

async function getBackendUrl() {
  const stored = await FactAIBrowserAPI.storage.get(['factaiBackendUrl']);
  const url = (stored && stored.factaiBackendUrl) || '';
  return url.trim().replace(/\/+$/, '');
}

// Plano gratuito/premium (ver options.js) — o backend só chama a IA quando
// plan === 'premium', mesmo que ANTHROPIC_API_KEY esteja configurada no
// servidor. Sem nada salvo ainda, assume gratuito.
async function getPlan() {
  const stored = await FactAIBrowserAPI.storage.get(['factaiPlan']);
  return stored && stored.factaiPlan === 'premium' ? 'premium' : 'free';
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function setBadge(tabId, verdict) {
  if (!tabId) return;
  const action = FactAIBrowserAPI.action;
  if (!action) return;
  action.setBadgeText({ tabId, text: BADGE_TEXT[verdict] || '' });
  action.setBadgeBackgroundColor({ tabId, color: BADGE_COLORS[verdict] || '#888888' });
}

function clearBadge(tabId) {
  const action = FactAIBrowserAPI.action;
  if (!action || !tabId) return;
  action.setBadgeText({ tabId, text: '' });
}

async function analyzeArticle(article, tabId) {
  const backendUrl = await getBackendUrl();

  if (!backendUrl) {
    const result = { status: 'not_configured' };
    if (tabId) resultsByTab.set(tabId, result);
    clearBadge(tabId);
    return result;
  }

  const plan = await getPlan();
  if (tabId) pendingByTab.add(tabId);

  try {
    const res = await fetchWithTimeout(
      `${backendUrl}/api/analyze`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...article, plan }),
      },
      FETCH_TIMEOUT_MS,
    );

    if (!res.ok) {
      let message = `O backend respondeu com erro ${res.status}.`;
      try {
        const body = await res.json();
        if (body && body.error) message = body.error;
      } catch {
        // resposta sem JSON — mantém mensagem genérica
      }
      const result = { status: 'error', message };
      if (tabId) resultsByTab.set(tabId, result);
      clearBadge(tabId);
      return result;
    }

    const data = await res.json();
    const result = { status: 'ok', article, data, analyzedAt: Date.now() };
    if (tabId) resultsByTab.set(tabId, result);
    setBadge(tabId, data.verdict);
    return result;
  } catch (err) {
    const timedOut = err && err.name === 'AbortError';
    const result = {
      status: 'error',
      message: timedOut
        ? 'O backend demorou demais para responder (timeout) — se o backend estiver no plano gratuito do Render, ele pode ter "dormido" e precisa de até 1 minuto pra acordar. Tente analisar de novo.'
        : `Não foi possível contatar o backend: ${err.message}`,
    };
    if (tabId) resultsByTab.set(tabId, result);
    clearBadge(tabId);
    return result;
  } finally {
    if (tabId) pendingByTab.delete(tabId);
  }
}

// Pergunta livre sobre o artigo já analisado da aba (recurso Premium —
// ver routes/ask.js no backend, que faz o gating de verdade). Reusa o
// artigo guardado em resultsByTab (a mesma extração usada na análise
// automática), não precisa pedir pro content script de novo.
async function askAboutArticle(tabId, question) {
  const cached = tabId ? resultsByTab.get(tabId) : null;
  if (!cached || cached.status !== 'ok' || !cached.article) {
    return { available: false, reason: 'Nenhuma análise desta página ainda — analise a página primeiro.' };
  }

  const backendUrl = await getBackendUrl();
  if (!backendUrl) {
    return { available: false, reason: 'Backend não configurado.' };
  }

  const plan = await getPlan();

  try {
    const res = await fetchWithTimeout(
      `${backendUrl}/api/ask`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...cached.article, question, plan }),
      },
      FETCH_TIMEOUT_MS,
    );

    if (!res.ok) {
      let message = `O backend respondeu com erro ${res.status}.`;
      try {
        const body = await res.json();
        if (body && body.error) message = body.error;
      } catch {
        // resposta sem JSON — mantém mensagem genérica
      }
      return { available: false, reason: message };
    }

    return await res.json();
  } catch (err) {
    const timedOut = err && err.name === 'AbortError';
    return {
      available: false,
      reason: timedOut ? 'A IA demorou demais para responder (timeout).' : `Não foi possível contatar o backend: ${err.message}`,
    };
  }
}

FactAIBrowserAPI.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) return false;

  if (message.type === 'FACTAI_ASK') {
    askAboutArticle(message.tabId, message.question).then(sendResponse);
    return true; // resposta assíncrona
  }

  if (message.type === 'FACTAI_ANALYZE') {
    const tabId = sender && sender.tab ? sender.tab.id : null;
    analyzeArticle(message.article, tabId).then(sendResponse);
    return true; // resposta assíncrona
  }

  if (message.type === 'FACTAI_NOT_NEWS') {
    // Content script decidiu (por sinais estruturais, não só tamanho de
    // texto) que a página não parece uma matéria jornalística — guarda o
    // estado e pinta um badge neutro (cinza), diferente dos 3 do semáforo,
    // pra deixar claro que a extensão olhou a página e decidiu não opinar,
    // em vez de simplesmente não ter rodado ainda.
    const tabId = sender && sender.tab ? sender.tab.id : null;
    const result = { status: 'not_news', reasons: message.reasons || [] };
    if (tabId) resultsByTab.set(tabId, result);
    setBadge(tabId, 'not_news');
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'FACTAI_GET_RESULT') {
    const tabId = message.tabId;
    const cached = tabId ? resultsByTab.get(tabId) : null;
    if (cached) {
      sendResponse(cached);
    } else if (tabId && pendingByTab.has(tabId)) {
      sendResponse({ status: 'pending' });
    } else {
      sendResponse({ status: 'no_data' });
    }
    return false;
  }

  if (message.type === 'FACTAI_REANALYZE') {
    const tabId = message.tabId;
    if (!tabId) {
      sendResponse({ status: 'error', message: 'Aba inválida.' });
      return false;
    }
    // O content script devolve o resultado REAL da nova análise (mesmo
    // formato do FACTAI_ANALYZE) — repassado direto, sem o popup precisar
    // adivinhar quanto tempo esperar. `force` (vindo do botão "Analisar
    // mesmo assim" no popup) pula a detecção de "isso é notícia?".
    FactAIBrowserAPI.tabs
      .sendMessage(tabId, { type: 'FACTAI_REQUEST_REANALYZE', force: Boolean(message.force) })
      .then((response) => {
        if (response && response.ok && response.result) {
          sendResponse(response.result);
        } else if (response && response.reason === 'not_news_page') {
          const result = { status: 'not_news', reasons: response.reasons || [] };
          resultsByTab.set(tabId, result);
          setBadge(tabId, 'not_news');
          sendResponse(result);
        } else {
          sendResponse({
            status: 'error',
            message: 'Não foi possível reanalisar esta página (recarregue a aba e tente novamente).',
          });
        }
      })
      .catch(() =>
        sendResponse({
          status: 'error',
          message: 'Não foi possível reanalisar esta página (recarregue a aba e tente novamente).',
        }),
      );
    return true;
  }

  return false;
});

// Limpa o cache/badge quando a aba navega para outra página, para não
// mostrar o resultado da página anterior enquanto a nova ainda não respondeu.
const nativeTabsApi = (typeof browser !== 'undefined' ? browser : chrome).tabs;

if (nativeTabsApi && nativeTabsApi.onUpdated) {
  nativeTabsApi.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.status === 'loading' && changeInfo.url) {
      resultsByTab.delete(tabId);
      pendingByTab.delete(tabId);
      clearBadge(tabId);
    }
  });
}

if (nativeTabsApi && nativeTabsApi.onRemoved) {
  nativeTabsApi.onRemoved.addListener((tabId) => {
    resultsByTab.delete(tabId);
    pendingByTab.delete(tabId);
  });
}
