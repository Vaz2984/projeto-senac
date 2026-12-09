'use strict';

const express = require('express');
const { answerQuestion, MAX_QUESTION_CHARS } = require('../analysis/llm');

const router = express.Router();

// Mesmos limites de analyze.js — o artigo é reenviado junto (o backend não
// guarda estado entre requisições) além da pergunta em si.
const MAX_FIELD_LENGTHS = {
  url: 2048,
  domain: 255,
  title: 500,
  text: 20000,
  author: 200,
  publishedDate: 100,
  question: MAX_QUESTION_CHARS,
};

function validateBody(body) {
  if (!body || typeof body !== 'object') {
    return { error: 'Corpo da requisição ausente ou inválido.' };
  }

  const { url, domain, title, text, author, publishedDate, question, plan: rawPlan } = body;
  const plan = rawPlan === 'premium' ? 'premium' : 'free';

  if (!question || typeof question !== 'string' || !question.trim()) {
    return { error: 'Campo "question" é obrigatório.' };
  }
  if (!text || typeof text !== 'string' || !text.trim()) {
    return { error: 'Campo "text" (artigo já analisado) é obrigatório para dar contexto à pergunta.' };
  }

  for (const [field, value] of Object.entries({ url, domain, title, text, author, publishedDate, question })) {
    if (value !== undefined && value !== null && typeof value !== 'string') {
      return { error: `Campo "${field}" deve ser texto.` };
    }
    const max = MAX_FIELD_LENGTHS[field];
    if (typeof value === 'string' && max && value.length > max) {
      return { error: `Campo "${field}" excede o tamanho máximo permitido (${max} caracteres).` };
    }
  }

  return {
    article: {
      title: (title || '').trim(),
      text: text.trim(),
      domain: (domain || '').trim(),
    },
    question: question.trim(),
    plan,
  };
}

router.post('/ask', async (req, res, next) => {
  try {
    const { error, article, question, plan } = validateBody(req.body);
    if (error) {
      return res.status(400).json({ error });
    }

    // Mesmo gating por plano do sinal de IA em /api/analyze: só chama a
    // Anthropic se plan === 'premium', mesmo com a chave configurada no
    // servidor.
    if (plan !== 'premium') {
      const gated = Boolean(process.env.ANTHROPIC_API_KEY);
      return res.json({
        available: false,
        gatedByPlan: gated,
        reason: gated
          ? 'Perguntas à IA disponíveis apenas no plano Premium (a partir de R$ 29,90/mês).'
          : 'Análise por IA não configurada (ANTHROPIC_API_KEY ausente).',
      });
    }

    const result = await answerQuestion({ ...article, question }, process.env.ANTHROPIC_API_KEY || null);

    // Log sem conteúdo do artigo nem da pergunta — só domínio + sucesso.
    // eslint-disable-next-line no-console
    console.log(`[ask] domain=${article.domain || '(desconhecido)'} available=${result.available}`);

    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
