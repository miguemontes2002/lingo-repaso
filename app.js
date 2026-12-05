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
  let sessionQueue = [];
  let spanishSide = false;
  let downloadUrl = null;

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
    if (downloadUrl) URL.revokeObjectURL(downloadUrl);
    downloadUrl = null;
    $('download').hidden = !data?.events.length;
    if (data?.events.length) {
      const payload = JSON.stringify({ format: 'lingo-progress', version: 1, libraryId: data.collection.libraryId, events: data.events });
      downloadUrl = URL.createObjectURL(new Blob([payload], { type: 'application/json' }));
      $('download').href = downloadUrl;
      $('download').download = `Lingo-progreso-${dateKey()}.json`;
    }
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
    if (data && !confirm(data.events.length
      ? 'Hay repasos guardados en el iPhone. Exporta el progreso e impórtalo en el PC antes de reemplazar la colección. ¿Ya lo hiciste?'
      : 'Se reemplazará la colección guardada en este iPhone. ¿Quieres continuar?')) {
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
  $('export').addEventListener('click', async () => {
    if (!data?.events.length) return;
    const payload = JSON.stringify({ format: 'lingo-progress', version: 1, libraryId: data.collection.libraryId, events: data.events });
    try {
      const file = new File([payload], `Lingo-progreso-${dateKey()}.json`, { type: 'application/json' });
      if (navigator.share && navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: 'Progreso de Lingo Clips' });
        message('Comprueba que guardaste o enviaste el archivo e impórtalo en el PC.');
      } else {
        message('Usa «Descargar archivo de progreso» y guárdalo en Archivos para importarlo en el PC.');
      }
    } catch (error) {
      if (error.name === 'AbortError') {
        message('No se compartió el archivo. Puedes intentarlo de nuevo o descargarlo.');
      } else {
        console.error('No se pudo compartir el progreso:', error);
        message(`No se pudo compartir: ${error.message}. Prueba «Descargar archivo de progreso».`);
      }
    }
  });
  const renderCard = () => {
    if (!sessionQueue.length) {
      renderHome();
      message('Repaso completado. Exporta el progreso para llevarlo al PC.');
      return;
    }
    current = data.collection.cards.find((card) => card.id === sessionQueue[0]);
    if (!current) throw new Error('No se encuentra la tarjeta de la sesión.');
    spanishSide = Boolean(current.back) && Math.random() < 0.5;
    $('home').hidden = true;
    $('study').hidden = false;
    $('counter').textContent = `${sessionQueue.length} ${sessionQueue.length === 1 ? 'pendiente' : 'pendientes'}`;
    $('deck').textContent = data.collection.decks.find((deck) => deck.id === current.deckId)?.name || 'Sin baraja';
    $('card-status').textContent = current.state === 'new' ? 'Tarjeta nueva' : 'Tarjeta en repaso';
    $('front').textContent = spanishSide ? current.back : current.front;
    $('prompt').textContent = spanishSide ? 'Escríbelo mentalmente en inglés' : 'Identifica el significado y contexto';
    $('front-phonetic').textContent = spanishSide ? '' : (current.phonetic || '');
    $('back').textContent = current.back || 'Traducción no disponible';
    $('phonetic').textContent = current.phonetic || 'Fonética no disponible';
    $('context').textContent = current.context ? `“${current.context}”` : 'Ejemplo no disponible';
    $('kind').textContent = current.kind === 'phrase' ? 'Frase' : 'Vocabulario';
    $('answer').hidden = true;
    $('review-card').classList.remove('is-revealed');
    $('grades').hidden = true;
    $('clip-answers').hidden = true;
    $('reveal').hidden = false;
    $('question').hidden = false;
    $('kind').hidden = false;
    $('clip-prompt').hidden = true;
    const available = (current.clips || []).filter((clip) => data.media[clip.path]);
    const questionId = window.LingoClips.chooseForReview({ ...current, clips: available });
    clipQuestion = Boolean(questionId);
    const clip = clipQuestion ? available.find((item) => item.id === questionId) : available[(current.reps || 0) % available.length];
    video.onloadedmetadata = null;
    video.onloadeddata = null;
    video.ontimeupdate = null;
    video.onerror = null;
    video.pause();
    video.removeAttribute('src');
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = null;
    $('clip-stage').replaceChildren(video);
    video.style.cssText = '';
    $('clip-stage').hidden = !clip || !clipQuestion;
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
        if (clip.endMs && video.currentTime * 1000 >= clip.endMs) video.currentTime = (clip.startMs || 0) / 1000;
      };
      video.onerror = () => {
        $('clip-answers').querySelectorAll('[data-grade]').forEach((button) => { button.disabled = true; });
        message('No se pudo reproducir este clip en el iPhone. Usa «Ver tarjeta» para continuar.');
      };
      video.load();
    }
    if (clipQuestion) {
      $('question').hidden = true;
      $('kind').hidden = true;
      $('clip-prompt').hidden = false;
      $('reveal').hidden = true;
      $('clip-answers').hidden = false;
    }
  };
  $('review').addEventListener('click', () => {
    message('');
    sessionQueue = queue().map((card) => card.id);
    lastAnswer = null;
    renderCard();
  });
  $('home-button').addEventListener('click', () => { sessionQueue = []; renderHome(); message(''); });
  $('reveal').addEventListener('click', () => {
    $('front').textContent = current.front;
    $('prompt').textContent = 'INGLÉS';
    $('front-phonetic').textContent = '';
    $('clip-stage').hidden = !video.getAttribute('src');
    $('answer').hidden = false;
    $('review-card').classList.add('is-revealed');
    $('reveal').hidden = true;
    $('grades').hidden = false;
    const previews = SRS.preview(current, new Date(), data.collection.srs);
    $('grades').querySelectorAll('[data-grade]').forEach((button) => {
      button.querySelector('small').textContent = previews[button.dataset.grade].label;
    });
  });
  $('skip-clip').addEventListener('click', () => {
    clipQuestion = false;
    $('clip-answers').hidden = true;
    $('question').hidden = false;
    $('kind').hidden = false;
    $('clip-prompt').hidden = true;
    $('reveal').hidden = false;
    $('clip-stage').hidden = true;
    video.pause();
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
      sessionQueue.shift();
      const horizon = now.getTime() + SRS.config(config).learnAheadMinutes * 60000;
      if (['learning', 'relearning'].includes(after.state) && new Date(after.due).getTime() <= horizon) sessionQueue.push(after.id);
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
