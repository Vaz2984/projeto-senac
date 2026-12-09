'use strict';

/* global FactAIBrowserAPI */

const STATES = ['loadingState', 'noDataState', 'notConfiguredState', 'errorState', 'notNewsState', 'resultState'];

const VERDICT_LABELS = {
  green: 'Confiável',
  yellow: 'Duvidoso — verifique com cuidado',
  red: 'Não acredite — sinais graves de desinformação',
};

const SIGNAL_LABELS = {
  domain: 'domínio',
  heuristics: 'heurísticas',
  llm: 'IA',
};

const CLAIM_VERDICT_LABELS = {
  false: 'Falso',
  questionable: 'Duvidoso',
  true: 'Verdadeiro',
  unverifiable: 'Não verificável',
};

let currentTabId = null;

function showState(stateId) {
  for (const id of STATES) {
    document.getElementById(id).classList.toggle('hidden', id !== stateId);
  }
}

function renderResult(data) {
  const circle = document.getElementById('semaphoreCircle');
  circle.className = `semaphore-circle ${data.verdict}`;

  document.getElementById('verdictLabel').textContent = VERDICT_LABELS[data.verdict] || data.verdict;
  document.getElementById('scoreLabel').textContent = `Confiança: ${data.score}/100`;

  const reasonsList = document.getElementById('reasonsList');
  reasonsList.innerHTML = '';
  (data.reasons || []).forEach((reason) => {
    const li = document.createElement('li');
    li.textContent = reason;
    reasonsList.appendChild(li);
  });

  const llmSection = document.getElementById('llmSection');
  if (data.llm && data.llm.summary) {
    document.getElementById('llmSummary').textContent = data.llm.summary;

    const claimsList = document.getElementById('llmClaimsList');
    claimsList.innerHTML = '';
    const claims = data.llm.claims || [];
    if (claims.length) {
      claims.forEach((claim) => {
        const li = document.createElement('li');
        li.className = 'claim-item';

        const badge = document.createElement('span');
        const verdict = CLAIM_VERDICT_LABELS[claim.verdict] ? claim.verdict : 'unverifiable';
        badge.className = `claim-badge ${verdict}`;
        badge.textContent = CLAIM_VERDICT_LABELS[verdict];
        li.appendChild(badge);

        const text = document.createElement('div');
        text.className = 'claim-text';
        text.textContent = claim.claim || '';
        li.appendChild(text);

        const explanation = document.createElement('div');
        explanation.className = 'claim-explanation';
        explanation.textContent = claim.explanation || '';
        li.appendChild(explanation);

        // Citação literal do próprio artigo que embasa o veredito — a prova
        // textual concreta, não só a conclusão da IA sobre ela.
        if (claim.evidence && claim.evidence.trim()) {
          const evidence = document.createElement('blockquote');
          evidence.className = 'claim-evidence';
          evidence.textContent = `"${claim.evidence.trim()}"`;
          li.appendChild(evidence);
        }

        claimsList.appendChild(li);
      });
      claimsList.classList.remove('hidden');
    } else {
      claimsList.classList.add('hidden');
    }

    llmSection.classList.remove('hidden');
  } else {
    llmSection.classList.add('hidden');
  }

  // Pergunte à IA (recurso Premium) só faz sentido mostrar quando a análise
  // por IA de fato rodou nesta mesma resposta — senão não há com o que
  // responder com contexto nenhum.
  document.getElementById('askSection').classList.toggle('hidden', !(data.llm && data.llm.summary));
  document.getElementById('askHistory').innerHTML = '';
  document.getElementById('askInput').value = '';
  setAskStatus('');

  // llmGatedByPlan só vem true quando a IA de fato existe no servidor mas
  // foi bloqueada por este ser o plano gratuito (ver backend/routes/analyze.js)
  // — nunca aparece se a IA simplesmente não está configurada no backend.
  document.getElementById('premiumUpsell').classList.toggle('hidden', !data.llmGatedByPlan);

  const signalsUsed = (data.signalsUsed || []).map((s) => SIGNAL_LABELS[s] || s);
  document.getElementById('signalsUsedLabel').textContent = signalsUsed.length
    ? `Sinais usados: ${signalsUsed.join(', ')}`
    : 'Nenhum sinal disponível';

  showState('resultState');
}

function renderFromBackgroundResult(result) {
  if (!result || result.status === 'no_data') {
    showState('noDataState');
    return;
  }
  if (result.status === 'not_configured') {
    showState('notConfiguredState');
    return;
  }
  if (result.status === 'error') {
    document.getElementById('errorMessage').textContent =
      result.message || 'Não foi possível analisar esta página.';
    showState('errorState');
    return;
  }
  if (result.status === 'not_news') {
    const list = document.getElementById('notNewsReasonsList');
    list.innerHTML = '';
    const reasons = result.reasons || [];
    if (reasons.length) {
      reasons.forEach((reason) => {
        const li = document.createElement('li');
        li.textContent = reason;
        list.appendChild(li);
      });
      list.classList.remove('hidden');
    } else {
      list.classList.add('hidden');
    }
    showState('notNewsState');
    return;
  }
  if (result.status === 'ok') {
    renderResult(result.data);
    return;
  }
  if (result.status === 'pending') {
    // Análise real já em andamento (ex.: backend do Render "acordando" do
    // plano gratuito, que pode levar até ~1 minuto) — mostra "Analisando…"
    // de verdade em vez de "nenhuma análise ainda", que parecia que nada
    // estava acontecendo e levava a clicar em "Analisar" sem necessidade.
    showState('loadingState');
    return;
  }
  showState('noDataState');
}

// loadResult() auto-repete enquanto o status for "pending", pra popup
// atualizar sozinho assim que o backend responder — sem isso, quem abre o
// popup logo após navegar (ou com o backend "dormindo" no Render) via só
// uma mensagem estática que não reflete o progresso real.
let pollGeneration = 0;

async function loadResult() {
  const myGeneration = ++pollGeneration;
  showState('loadingState');
  const result = await FactAIBrowserAPI.runtime.sendMessage({
    type: 'FACTAI_GET_RESULT',
    tabId: currentTabId,
  });
  if (myGeneration !== pollGeneration) return; // uma chamada mais nova já assumiu (ex.: reanálise manual)
  if (result && result.status === 'pending') {
    renderFromBackgroundResult(result);
    setTimeout(() => {
      if (myGeneration === pollGeneration) loadResult();
    }, 1500);
    return;
  }
  renderFromBackgroundResult(result);
}

async function triggerReanalyze(force = false) {
  pollGeneration++; // cancela qualquer polling de "pending" ainda agendado
  showState('loadingState');
  // FACTAI_REANALYZE já devolve o resultado real da nova análise (o
  // background espera o content script terminar) — sem timeout chutado.
  // `force`: usado pelo botão "Analisar mesmo assim" em notNewsState, pula
  // a detecção de "isso é notícia?" feita no content script.
  const result = await FactAIBrowserAPI.runtime.sendMessage({ type: 'FACTAI_REANALYZE', tabId: currentTabId, force });
  renderFromBackgroundResult(result);
}

function setAskStatus(text, type) {
  const el = document.getElementById('askStatus');
  el.textContent = text || '';
  el.className = `ask-status ${type || ''}`.trim();
  el.classList.toggle('hidden', !text);
}

async function askQuestion() {
  const input = document.getElementById('askInput');
  const question = input.value.trim();
  if (!question) {
    setAskStatus('Escreva uma pergunta antes de enviar.', 'error');
    return;
  }

  const askBtn = document.getElementById('askBtn');
  askBtn.disabled = true;
  setAskStatus('Perguntando…');

  try {
    const result = await FactAIBrowserAPI.runtime.sendMessage({
      type: 'FACTAI_ASK',
      tabId: currentTabId,
      question,
    });

    if (result && result.available && result.answer) {
      const history = document.getElementById('askHistory');
      const entry = document.createElement('li');
      entry.className = 'ask-entry';

      const q = document.createElement('div');
      q.className = 'ask-question';
      q.textContent = `Você: ${question}`;
      entry.appendChild(q);

      const a = document.createElement('div');
      a.className = 'ask-answer';
      a.textContent = result.answer;
      entry.appendChild(a);

      history.appendChild(entry);
      input.value = '';
      setAskStatus('');
    } else {
      setAskStatus(
        (result && result.reason) || 'Não foi possível obter uma resposta da IA agora.',
        'error',
      );
    }
  } catch (err) {
    setAskStatus(`Falha ao perguntar: ${err.message}`, 'error');
  } finally {
    askBtn.disabled = false;
  }
}

function openOptionsPage() {
  const runtimeApi = typeof browser !== 'undefined' ? browser : chrome; // eslint-disable-line no-undef
  if (runtimeApi.runtime.openOptionsPage) {
    runtimeApi.runtime.openOptionsPage();
  } else {
    window.open(FactAIBrowserAPI.runtime.getURL('src/options/options.html'));
  }
}

document.getElementById('optionsBtn').addEventListener('click', openOptionsPage);
document.getElementById('goToOptionsBtn').addEventListener('click', openOptionsPage);
// Sempre via arrow function: addEventListener('click', triggerReanalyze) passaria
// o próprio Event do clique como 1º argumento (viraria "force" sem querer, já
// que um Event é sempre truthy) — cada botão precisa controlar force explicitamente.
document.getElementById('analyzeBtn').addEventListener('click', () => triggerReanalyze(false));
document.getElementById('retryBtn').addEventListener('click', () => triggerReanalyze(false));
document.getElementById('reanalyzeBtn').addEventListener('click', () => triggerReanalyze(false));
document.getElementById('forceAnalyzeBtn').addEventListener('click', () => triggerReanalyze(true));
document.getElementById('upsellBtn').addEventListener('click', openOptionsPage);
document.getElementById('askBtn').addEventListener('click', askQuestion);
document.getElementById('askInput').addEventListener('keydown', (ev) => {
  // Enter envia a pergunta; Shift+Enter continua quebrando linha normalmente.
  if (ev.key === 'Enter' && !ev.shiftKey) {
    ev.preventDefault();
    askQuestion();
  }
});

(async function init() {
  const tabs = await FactAIBrowserAPI.tabs.query({ active: true, currentWindow: true });
  currentTabId = tabs && tabs[0] ? tabs[0].id : null;
  await loadResult();
})();
