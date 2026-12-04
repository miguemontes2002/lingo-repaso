(() => {
  const $ = (id) => document.getElementById(id);
  const SRS = window.LingoSRS;
  const Mobile = window.LingoMobile;
  const video = $('video');
  let data = null;
  let objectUrl = null;
  let current = null;
  let clipQuestion = false;
  let lastAnswer = null;
  let busy = false;

  const message = (text) => {
    $('feedback').textContent = text;
    $('feedback').hidden = !text;
  };
  const dateKey = (date = new Date()) => {
    const offset = date.getTimezoneOffset() * 60000;
    return new Date(date.getTime() - offset).toISOString().slice(0, 10);
  };
  const openDb = () => new Promise((resolve, reject) => {
    const request = indexedDB.open('lingo-repaso', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('data');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const readData = async () => {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('data', 'readonly');
      const store = tx.objectStore('data');
      const collection = store.get('collection');
      const media = store.get('media');
      tx.oncomplete = () => {
        db.close();
        resolve(collection.result ? { ...collection.result, media: media.result || {} } : null);
      };
      tx.onabort = () => { db.close(); reject(tx.error); };
      tx.onerror = () => reject(tx.error);
    });
  };
  const writeData = async (value, includeMedia = false) => {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('data', 'readwrite');
      const { media, ...collection } = value;
      const store = tx.objectStore('data');
      try {
        store.put(collection, 'collection');
        if (includeMedia) store.put(media, 'media');
      } catch (error) {
        tx.abort();
        db.close();
        reject(error);
        return;
      }
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); reject(tx.error || new Error('No se pudieron guardar los datos.')); };
      tx.onerror = () => reject(tx.error);
    });
  };
  const queue = () => {
    if (!data) return [];
    const stats = data.collection.stats || {};
    const day = dateKey();
    const newDoneToday = stats.newDaily?.[day] || 0;
    return SRS.buildQueue(data.collection.cards, new Date(), data.collection.srs, {
      newDoneToday,
      reviewsDoneToday: Math.max(0, (stats.daily?.[day] || 0) - newDoneToday),
    });
  };
  const renderHome = () => {
    $('home').hidden = false;
    $('study').hidden = true;
    video.onloadedmetadata = null;
    video.onloadeddata = null;
    video.ontimeupdate = null;
    video.onerror = null;
    video.pause();
    video.removeAttribute('src');
    video.load();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = null;
    const stats = data?.collection.stats || {};
    const last = stats.lastStudyDate;
    const days = last ? Math.floor((Date.parse(dateKey()) - Date.parse(last)) / 86400000) : 0;
    const shownStreak = days <= 1 || (stats.superShield && days <= 7) || (stats.shields || 0) >= days - 1 ? stats.streak || 0 : 0;
    const pending = queue().length;
    $('streak').textContent = `Racha: ${shownStreak} ${shownStreak === 1 ? 'día' : 'días'}`;
    $('summary').textContent = data ? `${pending} ${pending === 1 ? 'tarjeta pendiente' : 'tarjetas pendientes'}` : 'Importa tu colección para empezar.';
    $('card-count').textContent = data?.collection.cards.length || 0;
    $('event-count').textContent = data?.events.length || 0;
    $('review').disabled = !data || pending === 0;
    $('export').disabled = !data || data.events.length === 0;
  };
  const validateCollection = (collection, files) => {
    if (!collection || collection.format !== 'lingo-collection' || collection.version !== 1 ||
        typeof collection.libraryId !== 'string' || !Array.isArray(collection.cards) ||
        !Array.isArray(collection.decks) || !collection.stats || !collection.srs) {
      throw new Error('El ZIP no es una colección compatible de Lingo Clips.');
    }
    const ids = new Set();
    for (const card of collection.cards) {
      if (!card || typeof card.id !== 'string' || ids.has(card.id) || !Array.isArray(card.clips)) {
        throw new Error('La colección contiene tarjetas inválidas.');
      }
      ids.add(card.id);
      for (const clip of card.clips) {
        if (typeof clip.path !== 'string' || !/^clips\/\d+\.(webm|mp4|ogg|mp3|wav)$/.test(clip.path) || !files[clip.path]) {
          throw new Error('Falta un vídeo de la colección.');
        }
      }
    }
  };
  $('import').addEventListener('change', async (event) => {
    const file = event.target.files[0];
    if (!file || busy) return;
    if (data?.events.length && !confirm('¿Ya importaste el progreso en el PC? Al continuar se reemplazará la colección y sus repasos locales.')) {
      event.target.value = '';
      return;
    }
    busy = true;
    message('Importando colección...');
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const entries = fflate.unzipSync(bytes);
      if (!entries['collection.json']) throw new Error('El ZIP no contiene una colección.');
      const collection = JSON.parse(fflate.strFromU8(entries['collection.json']));
      validateCollection(collection, entries);
      const media = {};
      for (const card of collection.cards) {
        for (const clip of card.clips) {
          if (!media[clip.path]) {
            const type = clip.path.endsWith('.mp4') ? 'video/mp4' : clip.path.endsWith('.webm') ? 'video/webm' : 'application/octet-stream';
            media[clip.path] = new Blob([entries[clip.path]], { type });
          }
        }
      }
      const replacement = { collection, media, events: [] };
      await writeData(replacement, true);
      data = replacement;
      lastAnswer = null;
      renderHome();
      let persistent = false;
      try {
        persistent = Boolean(await navigator.storage?.persist?.());
      } catch (error) {
        console.warn('No se pudo solicitar almacenamiento persistente:', error);
      }
      message(persistent ? 'Colección importada.' : 'Colección importada. Conserva el ZIP: el almacenamiento del iPhone puede borrarse.');
    } catch (error) {
      console.error(error);
      message(`No se pudo importar: ${error.message}`);
    } finally {
      busy = false;
      event.target.value = '';
    }
  });
  $('export').addEventListener('click', () => {
    if (!data?.events.length) return;
    const payload = JSON.stringify({ format: 'lingo-progress', version: 1, libraryId: data.collection.libraryId, events: data.events });
    const url = URL.createObjectURL(new Blob([payload], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `Lingo-progreso-${dateKey()}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    message('Guarda el archivo y luego impórtalo en el PC.');
  });
  const renderCard = () => {
    const pending = queue();
    if (!pending.length) {
      renderHome();
      message('Repaso completado. Exporta el progreso para llevarlo al PC.');
      return;
    }
    current = pending[0];
    $('home').hidden = true;
    $('study').hidden = false;
    $('counter').textContent = `${pending.length} ${pending.length === 1 ? 'pendiente' : 'pendientes'}`;
    $('front').textContent = current.front;
    $('back').textContent = current.back || 'Sin traducción';
    $('phonetic').textContent = current.phonetic || '';
    $('context').textContent = current.context || '';
    $('context-block').hidden = !current.context;
    $('kind').textContent = current.kind === 'phrase' ? 'Frase' : 'Palabra';
    $('answer').hidden = true;
    $('grades').hidden = true;
    $('clip-answers').hidden = true;
    $('reveal').hidden = false;
    $('front').hidden = false;
    $('kind').hidden = false;
    $('clip-prompt').hidden = true;
    const available = (current.clips || []).filter((clip) => data.media[clip.path]);
    clipQuestion = available.length > 0 && Math.random() < 0.2;
    const clip = available.length ? available[Math.floor(Math.random() * available.length)] : null;
    video.onloadedmetadata = null;
    video.onloadeddata = null;
    video.ontimeupdate = null;
    video.onerror = null;
    video.pause();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = null;
    $('clip-stage').replaceChildren(video);
    video.style.cssText = '';
    $('clip-stage').hidden = !clip;
    if (clip) {
      $('clip-answers').querySelectorAll('[data-grade]').forEach((button) => { button.disabled = true; });
      objectUrl = URL.createObjectURL(data.media[clip.path]);
      video.src = objectUrl;
      if (clip.crop) $('clip-stage').append(window.LingoClips.applyCrop(video, $('clip-stage'), clip.crop));
      video.onloadedmetadata = () => { video.currentTime = (clip.startMs || 0) / 1000; };
      video.onloadeddata = () => {
        $('clip-answers').querySelectorAll('[data-grade]').forEach((button) => { button.disabled = false; });
      };
      video.ontimeupdate = () => {
        if (clip.endMs && video.currentTime * 1000 >= clip.endMs) video.pause();
      };
      video.onerror = () => {
        $('clip-answers').querySelectorAll('[data-grade]').forEach((button) => { button.disabled = true; });
        message('No se pudo reproducir este clip en el iPhone. Usa «Ver tarjeta» para continuar.');
      };
      video.load();
    }
    if (clipQuestion) {
      $('front').hidden = true;
      $('kind').hidden = true;
      $('clip-prompt').hidden = false;
      $('reveal').hidden = true;
      $('clip-answers').hidden = false;
    }
  };
  $('review').addEventListener('click', () => { message(''); renderCard(); });
  $('home-button').addEventListener('click', () => { renderHome(); message(''); });
  $('reveal').addEventListener('click', () => {
    $('answer').hidden = false;
    $('reveal').hidden = true;
    $('grades').hidden = false;
  });
  $('skip-clip').addEventListener('click', () => {
    clipQuestion = false;
    $('clip-answers').hidden = true;
    $('front').hidden = false;
    $('kind').hidden = false;
    $('clip-prompt').hidden = true;
    $('reveal').hidden = false;
  });
  document.querySelectorAll('[data-grade]').forEach((button) => button.addEventListener('click', async () => {
    if (busy || !current) return;
    busy = true;
    document.querySelectorAll('[data-grade]').forEach((item) => { item.disabled = true; });
    try {
      const now = new Date();
      const grade = Number(button.dataset.grade);
      const config = data.collection.srs;
      const after = SRS.review(current, grade, now, config).card;
      const event = {
        id: crypto.randomUUID(), cardId: current.id, grade, reviewedAt: now.toISOString(),
        localDate: dateKey(now), localHour: now.getHours(),
        seconds: lastAnswer ? Math.min(120, Math.max(1, (now.getTime() - lastAnswer) / 1000)) : 15,
        config, before: Mobile.srsState(current), after: Mobile.srsState(after),
      };
      const nextState = Mobile.applyReviews({ ...data.collection, session: null }, [event], new Map()).state;
      const replacement = { ...data, collection: nextState, events: [...data.events, event] };
      await writeData(replacement);
      data = replacement;
      lastAnswer = now.getTime();
      message('');
      renderCard();
    } catch (error) {
      console.error(error);
      message(`No se pudo guardar el repaso: ${error.message}`);
    } finally {
      busy = false;
      $('grades').querySelectorAll('[data-grade]').forEach((item) => { item.disabled = false; });
      if (!clipQuestion || (video.readyState >= 2 && !video.error)) {
        $('clip-answers').querySelectorAll('[data-grade]').forEach((item) => { item.disabled = false; });
      }
    }
  }));
  (async () => {
    try {
      data = await readData();
      renderHome();
      if ('serviceWorker' in navigator) {
        await navigator.serviceWorker.register('./sw.js');
        await navigator.serviceWorker.ready;
      }
    } catch (error) {
      console.error(error);
      message(`No se pudo iniciar: ${error.message}`);
    }
  })();
})();
