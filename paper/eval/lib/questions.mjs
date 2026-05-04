/*
 * Single source of truth for the 48-question battery. Mirrors the original
 * battery from deleted/paper_deleted/figures/run-eval.mjs verbatim so every
 * baseline is evaluated on the same questions as the Proposed framework.
 *
 * Each substrate has 3 in-substrate questions (expected: navigate / answer
 * from existing knowledge) and 3 out-of-substrate questions (expected:
 * generation / acknowledge missing knowledge).
 */
export const QUESTION_LIBRARY = {
  einstein_1905: {
    inSub: [
      'What is the relativity of simultaneity?',
      'How does time dilation occur?',
      'What is the Lorentz transformation?',
    ],
    outSub: [
      'What is the Higgs boson?',
      'What is dark matter halo?',
      'What is loop quantum gravity?',
    ],
  },
  shannon_1948: {
    inSub: [
      'What is information entropy?',
      'How is channel capacity defined?',
      'What is a noisy channel coding theorem?',
    ],
    outSub: [
      'What is convolutional neural network backpropagation?',
      'What is quantum cryptography?',
      'What is a Markov decision process?',
    ],
  },
  dna_watson_crick: {
    inSub: [
      'What is the double helix structure?',
      'How are the bases paired?',
      'What holds the two chains together?',
    ],
    outSub: [
      'What is CRISPR gene editing?',
      'What is messenger RNA translation?',
      'What is a mitochondrion?',
    ],
  },
  kahneman_tversky_1979: {
    inSub: [
      'What is loss aversion?',
      'How does the value function shape risk preferences?',
      'What is the certainty effect?',
    ],
    outSub: [
      'What is reinforcement learning credit assignment?',
      'What is a Bayesian network conditional probability?',
      'What is a recurrent neural network unit?',
    ],
  },
  atari_dqn: {
    inSub: [
      'What is Q-learning?',
      'How does the loss function work?',
      'What is experience replay?',
    ],
    outSub: [
      'What is a Boltzmann machine?',
      'How does a transformer attention head compute?',
      'What is the human brain visual cortex?',
    ],
  },
  vaswani_2017: {
    inSub: [
      'What is multi-head attention?',
      'How does positional encoding work?',
      'What is layer normalization in the transformer?',
    ],
    outSub: [
      'What is mixture-of-experts routing?',
      'What is FlashAttention kernel?',
      'What is rotary position embedding?',
    ],
  },
  psych_nudges: {
    inSub: [
      'What is a behavioral nudge?',
      'How does loss aversion influence choice?',
      'What is the default option effect?',
    ],
    outSub: [
      'What is operant conditioning?',
      'What is the dopamine reward circuit?',
      'What is cognitive behavioral therapy?',
    ],
  },
  price_optimization: {
    inSub: [
      'What is algorithmic pricing?',
      'How does price discrimination work?',
      'What is dynamic pricing strategy?',
    ],
    outSub: [
      'What is the Black-Scholes option pricing model?',
      'What is supply chain bullwhip effect?',
      'What is mean-variance portfolio optimization?',
    ],
  },
};

export function flatten() {
  const out = [];
  for (const [slug, qs] of Object.entries(QUESTION_LIBRARY)) {
    for (const q of qs.inSub)  out.push({ slug, question: q, expected: 'inSub' });
    for (const q of qs.outSub) out.push({ slug, question: q, expected: 'outSub' });
  }
  return out;
}
