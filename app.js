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
  let reviewClip = null;
  let cropBox = null;
  let fullFrame = false;
  let subtitlesVisible = true;

  const clipFeedback = (text) => {
    $('clip-feedback').textContent = text;
    $('clip-feedback').hidden = !text;
  };
  const clipBounds = () => {
    const start = (reviewClip?.startMs || 0) / 1000;
    const duration = Number.isFinite(video.duration) ? video.duration : Infinity;
    const requestedEnd = reviewClip?.endMs ? reviewClip.endMs / 1000 : duration;
    return { start, end: Math.max(start, Math.min(requestedEnd, duration)) };
  };
  const clock = (seconds) => {
    const whole = Math.floor(Math.max(0, seconds));
    return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
  };
  const paintClip = () => {
    if (!reviewClip) return;
    const { start, end } = clipBounds();
    const duration = Number.isFinite(end) ? end - start : 0;
    const elapsed = Math.max(0, Math.min(duration || Infinity, video.currentTime - start || 0));
    $('clip-time').textContent = `${clock(elapsed)} / ${duration ? clock(duration) : '—:—'}`;
    $('clip-seek').max = duration;
    $('clip-seek').value = elapsed;
    $('clip-seek').disabled = video.readyState < 2 || !duration;
    $('clip-play').textContent = video.paused ? 'Reproducir' : 'Pausar';
  };
  const updateClipOptions = () => {
    const showSubtitle = !clipQuestion && Boolean(reviewClip?.subtitle);
    $('clip-subtitle-toggle').hidden = !showSubtitle;
    $('clip-subtitle').hidden = !showSubtitle || !subtitlesVisible;
    $('clip-subtitle').textContent = showSubtitle ? reviewClip.subtitle : '';
    $('clip-subtitle-toggle').textContent = subtitlesVisible ? 'Ocultar subtítulos' : 'Mostrar subtítulos';
    $('clip-subtitle-toggle').setAttribute('aria-pressed', String(subtitlesVisible));
    $('clip-frame').hidden = !reviewClip?.crop;
    $('clip-frame').textContent = fullFrame ? 'Ver recorte' : 'Ver imagen completa';
    $('clip-options').hidden = !reviewClip;
  };
  const setClipFrame = () => {
    if (cropBox) cropBox.disposeCrop();
    cropBox = null;
    $('clip-stage').replaceChildren(video);
    video.style.cssText = '';
    if (reviewClip?.crop && !fullFrame) {
      cropBox = window.LingoClips.applyCrop(video, $('clip-stage'), reviewClip.crop);
      $('clip-stage').append(cropBox);
    }
    if (video.videoWidth && video.videoHeight) {
      const crop = !fullFrame && reviewClip?.crop;
      const width = video.videoWidth * (crop ? crop.w : 1);
      const height = video.videoHeight * (crop ? crop.h : 1);
      $('clip-stage').style.aspectRatio = `${width} / ${height}`;
    } else {
      $('clip-stage').style.aspectRatio = '16 / 9';
    }
    updateClipOptions();
  };
  const playClip = async () => {
    const source = video.src;
    try {
      await video.play();
      clipFeedback('');
    } catch (error) {
      if (video.src !== source) return;
      if (error.name === 'NotAllowedError' || error.name === 'AbortError') clipFeedback('Pulsa «Reproducir» para iniciar el clip.');
      else {
        console.error('No se pudo reproducir el clip:', error);
        clipFeedback('No se pudo reproducir el clip. Prueba de nuevo o continúa con la tarjeta.');
      }
    }
  };
  const resetClip = () => {
    video.pause();
    video.onloadedmetadata = null;
    video.onloadeddata = null;
    video.ontimeupdate = null;
    video.onerror = null;
    video.ondurationchange = null;
    video.onended = null;
    if (cropBox) cropBox.disposeCrop();
    cropBox = null;
    reviewClip = null;
    video.removeAttribute('src');
    video.load();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = null;
    $('clip-stage').replaceChildren(video);
    video.style.cssText = '';
    $('clip-player').hidden = true;
  };
  ['clip-play', 'clip-restart', 'clip-back', 'clip-forward'].forEach((id) => {
    $(id).disabled = true;
  });
  $('clip-play').addEventListener('click', () => {
    if (video.paused) playClip();
    else video.pause();
  });
  const seekClip = (seconds) => {
    const { start, end } = clipBounds();
    video.currentTime = Math.max(start, Math.min(seconds, Number.isFinite(end) ? Math.max(start, end - 0.01) : seconds));
    paintClip();
  };
  $('clip-restart').addEventListener('click', () => seekClip(clipBounds().start));
  $('clip-back').addEventListener('click', () => seekClip(video.currentTime - 5));
  $('clip-forward').addEventListener('click', () => seekClip(video.currentTime + 5));
  $('clip-seek').addEventListener('input', () => seekClip(clipBounds().start + Number($('clip-seek').value)));
  $('clip-frame').addEventListener('click', () => {
    const playing = !video.paused;
    fullFrame = !fullFrame;
    setClipFrame();
    if (playing && video.paused) playClip();
  });
  $('clip-subtitle-toggle').addEventListener('click', () => {
    subtitlesVisible = !subtitlesVisible;
    updateClipOptions();
  });
  $('clip-mute').addEventListener('click', () => {
    video.muted = !video.muted;
    $('clip-mute').textContent = video.muted ? 'Activar sonido' : 'Silenciar';
    $('clip-mute').setAttribute('aria-pressed', String(video.muted));
  });
  $('clip-speed').addEventListener('click', () => {
    const rates = [0.75, 1, 1.25, 1.5, 2];
    video.playbackRate = rates[(rates.indexOf(video.playbackRate) + 1) % rates.length];
    $('clip-speed').textContent = `Velocidad ${video.playbackRate}×`;
  });
  video.addEventListener('play', paintClip);
  video.addEventListener('pause', paintClip);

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
    resetClip();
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
            const extension = clip.path.slice(clip.path.lastIndexOf('.') + 1);
            const type = { mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav' }[extension];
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
    resetClip();
    reviewClip = clip;
    fullFrame = false;
    subtitlesVisible = true;
    clipFeedback('');
    ['clip-play', 'clip-restart', 'clip-back', 'clip-forward', 'clip-seek'].forEach((id) => { $(id).disabled = true; });
    $('clip-time').textContent = '0:00 / —:—';
    $('clip-seek').value = 0;
    $('clip-play').textContent = 'Reproducir';
    $('clip-player').hidden = !clip || !clipQuestion;
    if (clip) {
      $('clip-answers').querySelectorAll('[data-grade]').forEach((button) => { button.disabled = true; });
      objectUrl = URL.createObjectURL(data.media[clip.path]);
      video.src = objectUrl;
      setClipFrame();
      video.onloadedmetadata = () => {
        video.currentTime = clipBounds().start;
        if (video.videoWidth && video.videoHeight) {
          const crop = !fullFrame && clip.crop;
          $('clip-stage').style.aspectRatio = `${video.videoWidth * (crop ? crop.w : 1)} / ${video.videoHeight * (crop ? crop.h : 1)}`;
        }
        paintClip();
      };
      video.onloadeddata = () => {
        ['clip-play', 'clip-restart', 'clip-back', 'clip-forward'].forEach((id) => { $(id).disabled = false; });
        $('clip-answers').querySelectorAll('[data-grade]').forEach((button) => { button.disabled = false; });
        paintClip();
      };
      video.ontimeupdate = () => {
        const { start, end } = clipBounds();
        if (Number.isFinite(end) && end > start && video.currentTime >= end) video.currentTime = start;
        paintClip();
      };
      video.ondurationchange = paintClip;
      video.onended = () => {
        if ($('clip-player').hidden) return;
        video.currentTime = clipBounds().start;
        playClip();
      };
      video.onerror = () => {
        ['clip-play', 'clip-restart', 'clip-back', 'clip-forward', 'clip-seek'].forEach((id) => { $(id).disabled = true; });
        $('clip-answers').querySelectorAll('[data-grade]').forEach((button) => { button.disabled = true; });
        clipFeedback('No se pudo reproducir este clip en el iPhone. Continúa con la tarjeta.');
      };
      video.load();
    }
    if (clipQuestion) {
      $('question').hidden = true;
      $('kind').hidden = true;
      $('clip-prompt').hidden = false;
      $('reveal').hidden = true;
      $('clip-answers').hidden = false;
      playClip();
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
    $('clip-player').hidden = !reviewClip;
    $('answer').hidden = false;
    $('review-card').classList.add('is-revealed');
    $('reveal').hidden = true;
    $('grades').hidden = false;
    if (reviewClip) {
      setClipFrame();
      playClip();
    }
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
    $('clip-player').hidden = true;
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
