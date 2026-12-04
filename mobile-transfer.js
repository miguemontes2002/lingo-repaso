(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./srs'));
  else root.LingoMobile = factory(root.LingoSRS);
}(typeof self !== 'undefined' ? self : this, (SRS) => {

const FIELDS = ['state', 'step', 'stability', 'difficulty', 'due', 'lastReview', 'reps', 'lapses', 'scheduledDays', 'leech'];

const srsState = (card) => Object.fromEntries(FIELDS.map((field) => [field, card[field]]));

const equalState = (left, right) => FIELDS.every((field) => left[field] === right[field]);

const applyReviews = (state, events, imported) => {
  if (!Array.isArray(events)) throw new Error('El archivo de progreso no contiene repasos válidos.');
  if (state.session) throw new Error('Termina la sesión activa en el PC antes de importar el progreso.');
  const next = structuredClone(state);
  const logs = [];
  const ids = new Set();
  for (const event of events) {
    if (!event || typeof event.id !== 'string' || !event.id || ids.has(event.id)) {
      throw new Error('El archivo contiene identificadores de repaso duplicados o inválidos.');
    }
    ids.add(event.id);
    if (imported.has(event.id)) {
      if (imported.get(event.id) !== JSON.stringify(event)) throw new Error('Un repaso importado tiene datos diferentes.');
      continue;
    }
    const card = next.cards.find((item) => item.id === event.cardId);
    const when = new Date(event.reviewedAt);
    if (!card || !Number.isFinite(when.getTime()) || !event.before || !event.after ||
        ![1, 2, 3, 4].includes(event.grade) || !equalState(srsState(card), event.before)) {
      throw new Error('Hay un conflicto con una tarjeta. No se ha importado ningún repaso.');
    }
    const result = SRS.review(card, event.grade, when, event.config || {});
    if (!equalState(srsState(result.card), event.after)) {
      throw new Error('El cálculo del repaso no coincide. No se ha importado ningún cambio.');
    }
    const date = event.localDate;
    const hour = event.localHour;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isInteger(hour) || hour < 0 || hour > 23 ||
        !Number.isFinite(event.seconds) || event.seconds < 1 || event.seconds > 120) {
      throw new Error('El archivo contiene estadísticas de repaso inválidas.');
    }
    const stats = next.stats;
    if (stats.lastStudyDate && date < stats.lastStudyDate) {
      throw new Error('Los repasos son anteriores al progreso del PC. No se ha importado ningún cambio.');
    }
    const wasNew = card.state === 'new';
    Object.assign(card, result.card);
    stats.reviewed = (stats.reviewed || 0) + 1;
    if (event.grade > 1) stats.correct = (stats.correct || 0) + 1;
    stats.studySeconds = (stats.studySeconds || 0) + event.seconds;
    if (stats.lastStudyDate !== date) {
      if (stats.lastStudyDate && stats.streak) {
        const base = stats.shieldCovered && stats.shieldCovered > stats.lastStudyDate ? stats.shieldCovered : stats.lastStudyDate;
        const missed = Math.max(0, Math.round((Date.parse(date) - Date.parse(base)) / 86400000) - 1);
        if (missed > 0) {
          if (stats.superShield) {
            if (missed >= 7) { stats.streak = 0; stats.superShield = false; }
          } else if ((stats.shields || 0) >= missed) {
            stats.shields -= missed;
          } else {
            stats.streak = 0;
            stats.shields = 0;
          }
        }
      }
      stats.streak = (stats.streak || 0) + 1;
      stats.shieldSaved = false;
      stats.shieldCovered = null;
    }
    if (!stats.superShield) {
      stats.shieldProgress = (stats.shieldProgress || 0) + 1;
      if (stats.shieldProgress >= 50) {
        stats.shieldProgress = 0;
        stats.shields = (stats.shields || 0) + 1;
        if (stats.shields > 2) { stats.shields = 0; stats.superShield = true; }
      }
    }
    stats.lastStudyDate = date;
    stats.bestStreak = Math.max(stats.bestStreak || 0, stats.streak || 0);
    stats.hourly = stats.hourly || {};
    stats.hourly[hour] = (stats.hourly[hour] || 0) + 1;
    stats.daily = stats.daily || {};
    stats.daily[date] = (stats.daily[date] || 0) + 1;
    stats.newDaily = stats.newDaily || {};
    if (wasNew) stats.newDaily[date] = (stats.newDaily[date] || 0) + 1;
    next.progress = next.progress || {};
    if (!next.progress.daily || next.progress.daily.date !== date) {
      next.progress.daily = { date, doneIds: [] };
    }
    if (!Array.isArray(next.progress.daily.doneIds)) next.progress.daily.doneIds = [];
    const horizon = when.getTime() + SRS.config(event.config || {}).learnAheadMinutes * 60000;
    if (!(['learning', 'relearning'].includes(card.state) && new Date(card.due).getTime() <= horizon) &&
        !next.progress.daily.doneIds.includes(card.id)) {
      next.progress.daily.doneIds.push(card.id);
    }
    logs.push({ event, log: result.log });
  }
  return { state: next, logs };
};

return { srsState, applyReviews };
}));
