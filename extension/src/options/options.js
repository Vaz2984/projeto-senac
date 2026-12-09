'use strict';

/* global FactAIBrowserAPI */

const urlInput = document.getElementById('backendUrl');
const statusEl = document.getElementById('statusMessage');
const signalsList = document.getElementById('signalsList');

function setStatus(text, type) {
  statusEl.textContent = text;
  statusEl.className = `status ${type || ''}`.trim();
}

function normalizeUrl(value) {
  return value.trim().replace(/\/+$/, '');
}

function isValidHttpUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

async function loadSavedUrl() {
  const stored = await FactAIBrowserAPI.storage.get(['factaiBackendUrl']);
  if (stored && stored.factaiBackendUrl) {
    urlInput.value = stored.factaiBackendUrl;
  }
}

async function saveUrl() {
  const url = normalizeUrl(urlInput.value);
  if (!url) {
    setStatus('Informe a URL do backend antes de salvar.', 'error');
    return;
  }
  if (!isValidHttpUrl(url)) {
    setStatus('URL inválida — use algo como https://seu-backend.onrender.com', 'error');
    return;
  }
  await FactAIBrowserAPI.storage.set({ factaiBackendUrl: url });
  setStatus('Salvo! A extensão já vai usar este backend nas próximas análises.', 'ok');
}

async function testConnection() {
  const url = normalizeUrl(urlInput.value);
  if (!url || !isValidHttpUrl(url)) {
    setStatus('Informe uma URL válida antes de testar.', 'error');
    return;
  }

  setStatus('Testando conexão…', '');
  signalsList.innerHTML = '<li class="muted">Testando…</li>';

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(`${url}/api/health`, { signal: controller.signal });
    clearTimeout(timer);

    if (!res.ok) {
      setStatus(`O backend respondeu com erro ${res.status}.`, 'error');
      signalsList.innerHTML = '<li class="muted">—</li>';
      return;
    }

    const data = await res.json();
    setStatus('Conexão bem-sucedida!', 'ok');

    signalsList.innerHTML = '';
    const items = [
      ['Domínio + heurísticas', true],
      ['Análise por IA (Anthropic)', Boolean(data.signals && data.signals.llm)],
    ];
    for (const [label, active] of items) {
      const li = document.createElement('li');
      li.textContent = `${active ? '✅' : '⭕'} ${label}${active ? '' : ' (não configurado)'}`;
      signalsList.appendChild(li);
    }
  } catch (err) {
    const timedOut = err && err.name === 'AbortError';
    setStatus(
      timedOut ? 'O backend demorou demais para responder.' : `Não foi possível conectar: ${err.message}`,
      'error',
    );
    signalsList.innerHTML = '<li class="muted">—</li>';
  }
}

// --- Plano (Gratuito / Premium Mensal / Premium Anual) ---------------------
//
// MODO DE DEMONSTRAÇÃO: não há gateway de pagamento integrado ainda — os
// botões abaixo só gravam o plano localmente (chrome.storage) pra simular o
// que aconteceria depois de uma assinatura bem-sucedida. O backend só se
// importa com "free" vs "premium" (único campo que de fato muda o
// comportamento — chama a IA ou não); "billing" (mensal/anual) é só pra
// saber qual cartão destacar aqui e informar, não muda nenhuma regra real.
const freeCard = document.getElementById('planFreeCard');
const monthlyCard = document.getElementById('planMonthlyCard');
const annualCard = document.getElementById('planAnnualCard');
const planCurrentLabel = document.getElementById('planCurrentLabel');

const BILLING_LABELS = {
  monthly: 'Premium Mensal (R$ 29,90/mês)',
  annual: 'Premium Anual (R$ 299,00/ano)',
};

async function getPlanState() {
  const stored = await FactAIBrowserAPI.storage.get(['factaiPlan', 'factaiBilling']);
  const plan = stored && stored.factaiPlan === 'premium' ? 'premium' : 'free';
  const billing = stored && stored.factaiBilling === 'annual' ? 'annual' : 'monthly';
  return { plan, billing };
}

function renderPlan({ plan, billing }) {
  freeCard.classList.toggle('active', plan === 'free');
  monthlyCard.classList.toggle('active', plan === 'premium' && billing === 'monthly');
  annualCard.classList.toggle('active', plan === 'premium' && billing === 'annual');
  planCurrentLabel.textContent =
    plan === 'premium' ? `Seu plano atual: ${BILLING_LABELS[billing]} — análise por IA ativa.` : 'Seu plano atual: Gratuito.';
}

async function loadPlan() {
  renderPlan(await getPlanState());
}

async function selectPlan(plan, billing) {
  await FactAIBrowserAPI.storage.set({ factaiPlan: plan, factaiBilling: billing || 'monthly' });
  renderPlan({ plan, billing: billing || 'monthly' });
  setStatus(
    plan === 'premium'
      ? `${BILLING_LABELS[billing || 'monthly']} ativado (demonstração) — a análise por IA entra na próxima análise.`
      : 'Voltou para o plano Gratuito.',
    'ok',
  );
}

for (const btn of document.querySelectorAll('.plan-select-btn')) {
  btn.addEventListener('click', () => selectPlan(btn.dataset.plan, btn.dataset.billing));
}
loadPlan();

document.getElementById('saveBtn').addEventListener('click', saveUrl);
document.getElementById('testBtn').addEventListener('click', testConnection);

loadSavedUrl();
