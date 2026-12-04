/*
 * Motor de repetición espaciada de Lingo Clips.
 *
 * Basado en FSRS-5 (Free Spaced Repetition Scheduler, modelo DSR: Dificultad, Estabilidad,
 * Recuperabilidad), que modela la curva del olvido con una potencia (Ebbinghaus / Wixted) y
 * la estabilidad creciente por repaso espaciado (efecto de espaciado, "desirable difficulty").
 * Se combina con pasos de aprendizaje/reaprendizaje en minutos (como Anki), gestión de lapsos,
 * detección de "leeches", retención objetivo configurable, cambio de día a las 04:00 y
 * cola de repaso con límites diarios. Todo es determinista y se puede probar sin interfaz.
 *
 * Calificaciones: 1 = Otra vez, 2 = Difícil, 3 = Bien, 4 = Fácil.
 * Estados: new, learning, review, relearning.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LingoSRS = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  const DAY_MS = 86400000;
  const MIN_MS = 60000;
  const DECAY = -0.5;
  const FACTOR = 19 / 81;

  const DEFAULT_CONFIG = Object.freeze({
    desiredRetention: 0.9,
    learningSteps: [1, 10],
    relearningSteps: [10],
    maxIntervalDays: 36500,
    leechThreshold: 8,
    rolloverHour: 4,
    learnAheadMinutes: 20,
    newPerDay: 20,
    reviewsPerDay: 200,
    w: [0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575, 0.1192,
      1.01925, 1.9395, 0.11, 0.29605, 2.2698, 0.2315, 2.9898, 0.51655, 0.6621],
  });

  const GRADE_NAMES = { 1: 'OTRA VEZ', 2: 'DIFÍCIL', 3: 'BIEN', 4: 'FÁCIL' };
  const GRADE_BY_NAME = { 'OTRA VEZ': 1, 'DIFÍCIL': 2, BIEN: 3, 'FÁCIL': 4 };

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const config = (overrides) => {
    const merged = { ...DEFAULT_CONFIG, ...(overrides || {}) };
    if (!Array.isArray(merged.w) || merged.w.length !== DEFAULT_CONFIG.w.length) merged.w = DEFAULT_CONFIG.w;
    merged.desiredRetention = clamp(Number(merged.desiredRetention) || 0.9, 0.7, 0.99);
    return merged;
  };

  const newCardState = (now = new Date()) => ({
    state: 'new',
    step: 0,
    stability: 0,
    difficulty: 0,
    due: new Date(now).toISOString(),
    lastReview: null,
    reps: 0,
    lapses: 0,
    scheduledDays: 0,
    leech: false,
  });

  // Convierte tarjetas del prototipo alpha-1.0 (intervalo en minutos) al modelo actual.
  const ensureSrs = (card, now = new Date()) => {
    if (card.state && ['new', 'learning', 'review', 'relearning'].includes(card.state)) return card;
    const base = newCardState(now);
    const legacyReviews = Number(card.reviews) || 0;
    if (legacyReviews > 0) {
      const days = Math.max(1, (Number(card.interval) || 0) / 1440);
      Object.assign(base, {
        state: 'review',
        stability: days,
        difficulty: 5,
        reps: legacyReviews,
        scheduledDays: Math.round(days),
        lastReview: card.due ? new Date(new Date(card.due).getTime() - (Number(card.interval) || 0) * MIN_MS).toISOString() : null,
        due: card.due || base.due,
      });
    } else if (card.due) {
      base.due = card.due;
    }
    delete card.interval;
    delete card.lastGrade;
    delete card.reviews;
    return Object.assign(card, base);
  };

  const retrievability = (elapsedDays, stability) => {
    if (!stability || stability <= 0) return 0;
    return (1 + (FACTOR * Math.max(0, elapsedDays)) / stability) ** DECAY;
  };

  const intervalForRetention = (stability, retention, maxDays) => {
    const days = (stability / FACTOR) * (retention ** (1 / DECAY) - 1);
    return clamp(Math.round(days), 1, maxDays);
  };

  const initialStability = (grade, w) => Math.max(0.01, w[grade - 1]);
  const initialDifficulty = (grade, w) => clamp(w[4] - Math.exp(w[5] * (grade - 1)) + 1, 1, 10);
  const nextDifficulty = (difficulty, grade, w) => {
    const delta = -w[6] * (grade - 3);
    const damped = difficulty + (delta * (10 - difficulty)) / 9;
    return clamp(w[7] * initialDifficulty(4, w) + (1 - w[7]) * damped, 1, 10);
  };
  const shortTermStability = (stability, grade, w) => {
    let next = stability * Math.exp(w[17] * (grade - 3 + w[18]));
    if (grade >= 3) next = Math.max(next, stability);
    return Math.max(0.01, next);
  };
  const recallStability = (difficulty, stability, r, grade, w) => {
    const hardPenalty = grade === 2 ? w[15] : 1;
    const easyBonus = grade === 4 ? w[16] : 1;
    const gain = Math.exp(w[8]) * (11 - difficulty) * stability ** -w[9] * (Math.exp(w[10] * (1 - r)) - 1) * hardPenalty * easyBonus;
    return Math.max(0.01, stability * (1 + gain));
  };
  const forgetStability = (difficulty, stability, r, w) => {
    const next = w[11] * difficulty ** -w[12] * ((stability + 1) ** w[13] - 1) * Math.exp(w[14] * (1 - r));
    return Math.max(0.01, Math.min(next, stability));
  };

  // Con cambio de día a las 04:00 se programa "para el día X a la hora de cambio",
  // de modo que estudiar cada día a la misma hora nunca deja una tarjeta "casi" pendiente.
  const dueForDays = (now, days, rolloverHour) => {
    const shifted = new Date(now.getTime() - rolloverHour * 3600000);
    return new Date(shifted.getFullYear(), shifted.getMonth(), shifted.getDate() + days, rolloverHour, 0, 0, 0);
  };
  const dueForMinutes = (now, minutes) => new Date(now.getTime() + minutes * MIN_MS);

  const graduate = (card, now, cfg) => {
    const days = intervalForRetention(card.stability, cfg.desiredRetention, cfg.maxIntervalDays);
    card.state = 'review';
    card.step = 0;
    card.scheduledDays = days;
    card.due = dueForDays(now, days, cfg.rolloverHour).toISOString();
  };

  const stepDelay = (steps, step, grade) => {
    const current = steps[Math.min(step, steps.length - 1)];
    if (grade === 2 && step === 0) {
      const next = steps.length > 1 ? steps[1] : current * 1.5;
      return steps.length > 1 ? (current + next) / 2 : Math.min(next, current + 1440);
    }
    return current;
  };

  const applyLearningStep = (card, grade, now, cfg, steps) => {
    if (grade === 4 || steps.length === 0) return graduate(card, now, cfg);
    if (grade === 1) {
      card.step = 0;
    } else if (grade === 3) {
      if (card.step + 1 >= steps.length) return graduate(card, now, cfg);
      card.step += 1;
    }
    card.scheduledDays = 0;
    card.due = dueForMinutes(now, stepDelay(steps, card.step, grade)).toISOString();
    return undefined;
  };

  const reviewIntervals = (card, r, cfg) => {
    const { w } = cfg;
    const pick = (grade) => intervalForRetention(recallStability(card.difficulty, card.stability, r, grade, w), cfg.desiredRetention, cfg.maxIntervalDays);
    const hard = pick(2);
    const good = Math.max(pick(3), hard + 1);
    const easy = Math.max(pick(4), good + 1);
    return { 2: Math.min(hard, cfg.maxIntervalDays), 3: Math.min(good, cfg.maxIntervalDays), 4: Math.min(easy, cfg.maxIntervalDays) };
  };

  /**
   * Aplica una calificación y devuelve { card, log }. No modifica la tarjeta original.
   * `log` contiene lo necesario para optimizar FSRS en el futuro (revlog).
   */
  const review = (input, grade, now = new Date(), overrides) => {
    if (![1, 2, 3, 4].includes(grade)) throw new Error(`Calificación no válida: ${grade}`);
    const cfg = config(overrides);
    const { w } = cfg;
    const card = { ...ensureSrs({ ...input }, now) };
    const before = { state: card.state, stability: card.stability, difficulty: card.difficulty, due: card.due };
    const elapsedDays = card.lastReview ? Math.max(0, (now.getTime() - new Date(card.lastReview).getTime()) / DAY_MS) : 0;

    if (card.state === 'new') {
      card.stability = initialStability(grade, w);
      card.difficulty = initialDifficulty(grade, w);
      card.state = 'learning';
      card.step = 0;
      applyLearningStep(card, grade, now, cfg, cfg.learningSteps);
    } else if (card.state === 'learning' || card.state === 'relearning') {
      card.stability = shortTermStability(card.stability, grade, w);
      card.difficulty = nextDifficulty(card.difficulty, grade, w);
      applyLearningStep(card, grade, now, cfg, card.state === 'learning' ? cfg.learningSteps : cfg.relearningSteps);
    } else {
      const r = retrievability(elapsedDays, card.stability);
      if (grade === 1) {
        card.lapses += 1;
        card.stability = forgetStability(card.difficulty, card.stability, r, w);
        card.difficulty = nextDifficulty(card.difficulty, grade, w);
        if (card.lapses >= cfg.leechThreshold) card.leech = true;
        card.state = 'relearning';
        card.step = 0;
        if (cfg.relearningSteps.length === 0) graduate(card, now, cfg);
        else {
          card.scheduledDays = 0;
          card.due = dueForMinutes(now, cfg.relearningSteps[0]).toISOString();
        }
      } else {
        const days = reviewIntervals(card, r, cfg)[grade];
        card.stability = recallStability(card.difficulty, card.stability, r, grade, w);
        card.difficulty = nextDifficulty(card.difficulty, grade, w);
        card.scheduledDays = days;
        card.due = dueForDays(now, days, cfg.rolloverHour).toISOString();
      }
    }

    card.reps += 1;
    card.lastReview = now.toISOString();
    return {
      card,
      log: {
        cardId: input.id,
        grade,
        reviewedAt: now.toISOString(),
        stateBefore: before.state,
        stateAfter: card.state,
        stabilityBefore: before.stability,
        difficultyBefore: before.difficulty,
        elapsedDays,
        scheduledDays: card.scheduledDays,
        due: card.due,
      },
    };
  };

  const formatDelay = (ms) => {
    const minutes = ms / MIN_MS;
    if (minutes < 1) return '<1 min';
    if (minutes < 60) return `${Math.round(minutes)} min`;
    const hours = minutes / 60;
    if (hours < 24) return `${Math.round(hours)} h`;
    const days = hours / 24;
    if (days < 30) return `${Math.round(days)} d`;
    if (days < 365) return `${(days / 30.44).toFixed(1).replace(/\.0$/, '')} mes`;
    return `${(days / 365.25).toFixed(1).replace(/\.0$/, '')} a`;
  };

  // Vista previa de cuándo volvería a aparecer la tarjeta con cada botón.
  const preview = (card, now = new Date(), overrides) => {
    const out = {};
    [1, 2, 3, 4].forEach((grade) => {
      const next = review(card, grade, now, overrides).card;
      out[grade] = { due: next.due, label: formatDelay(new Date(next.due).getTime() - now.getTime()) };
    });
    return out;
  };

  const isDue = (card, now = new Date(), overrides) => {
    if (card.state === 'new') return true;
    const cfg = config(overrides);
    const limit = ['learning', 'relearning'].includes(card.state) ? now.getTime() + cfg.learnAheadMinutes * MIN_MS : now.getTime();
    return new Date(card.due).getTime() <= limit;
  };

  /**
   * Cola de estudio: primero aprendizaje (más urgentes), luego repasos (los más olvidados antes),
   * por último nuevas, respetando los límites diarios.
   * options: { newDoneToday, reviewsDoneToday, ignoreLimits }
   */
  const buildQueue = (cards, now = new Date(), overrides, options = {}) => {
    const cfg = config(overrides);
    const due = cards.filter((card) => isDue(card, now, cfg));
    const byDue = (a, b) => new Date(a.due).getTime() - new Date(b.due).getTime();
    const learning = due.filter((card) => ['learning', 'relearning'].includes(card.state)).sort(byDue);
    const reviews = due.filter((card) => card.state === 'review')
      .sort((a, b) => retrievability((now - new Date(a.lastReview)) / DAY_MS, a.stability) - retrievability((now - new Date(b.lastReview)) / DAY_MS, b.stability));
    const fresh = due.filter((card) => card.state === 'new');
    if (options.ignoreLimits) return [...learning, ...reviews, ...fresh];
    const reviewRoom = Math.max(0, cfg.reviewsPerDay - (options.reviewsDoneToday || 0));
    const newRoom = Math.max(0, cfg.newPerDay - (options.newDoneToday || 0));
    return [...learning, ...reviews.slice(0, reviewRoom), ...fresh.slice(0, newRoom)];
  };

  return {
    DEFAULT_CONFIG,
    GRADE_NAMES,
    GRADE_BY_NAME,
    config,
    newCardState,
    ensureSrs,
    retrievability,
    intervalForRetention,
    review,
    preview,
    isDue,
    buildQueue,
    formatDelay,
  };
}));
