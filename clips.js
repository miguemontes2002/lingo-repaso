/*
 * Utilidades de reproducción de clips, compartidas por Repaso, miniedición y Megaedit.
 * Los clips se guardan como nombre de archivo dentro de la carpeta de datos (clips\);
 * el rango (startMs/endMs) es no destructivo: el archivo original no se recorta.
 */
(function (root) {
  const ABSOLUTE = /^(https?:|file:|blob:|data:)/i;

  const url = (clip) => {
    const value = clip && (clip.path || clip.url);
    if (!value) return '';
    if (ABSOLUTE.test(value)) return value;
    const dir = root.lingoCapture && root.lingoCapture.clipsDir();
    if (!dir) return value;
    return `file:///${dir.replace(/\\/g, '/').replace(/^\/+/, '')}/${encodeURIComponent(value)}`.replace(/#/g, '%23');
  };

  const chooseForReview = (card, random = Math.random) => {
    const clips = (card.clips || []).filter((clip) => clip.id && url(clip));
    if (!clips.length || random() >= 0.2) return null;
    return clips[Math.floor(random() * clips.length)].id;
  };

  // MediaRecorder genera WebM sin duración: se fuerza a calcularla para poder buscar dentro del clip.
  const prepare = (video) => new Promise((resolve) => {
    const onMeta = () => {
      if (Number.isFinite(video.duration)) {
        resolve();
        return;
      }
      const back = () => {
        video.removeEventListener('timeupdate', back);
        video.currentTime = 0;
        resolve();
      };
      video.addEventListener('timeupdate', back);
      video.currentTime = 1e7;
    };
    if (video.readyState >= 1) onMeta();
    else video.addEventListener('loadedmetadata', onMeta, { once: true });
  });

  // Reproduce solo el rango elegido, en bucle si se pide.
  const playRange = (video, startMs, endMs, loop) => {
    const start = (startMs || 0) / 1000;
    const end = endMs ? endMs / 1000 : Infinity;
    const onTime = () => {
      if (video.currentTime < end) return;
      if (loop) video.currentTime = start;
      else video.pause();
    };
    video.addEventListener('timeupdate', onTime);
    if (video.currentTime < start || video.currentTime >= end) video.currentTime = start;
    video.play().catch(() => {});
    return () => video.removeEventListener('timeupdate', onTime);
  };

  // Recorte no destructivo: crop = {x, y, w, h} normalizado (0-1) sobre el fotograma completo.
  // Devuelve un contenedor que recorta visualmente el video; el archivo original no cambia.
  const applyCrop = (video, stage, crop) => {
    const box = document.createElement('div');
    box.style.cssText = 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none';
    const win = document.createElement('div');
    win.style.cssText = 'position:relative;overflow:hidden;pointer-events:none';
    video.className = '';
    video.style.cssText = 'position:absolute;pointer-events:auto;object-fit:fill;max-width:none;max-height:none';
    win.append(video);
    box.append(win);
    const fit = () => {
      const vw = video.videoWidth || 16;
      const vh = video.videoHeight || 9;
      const current = crop;
      const ratio = (current.w * vw) / (current.h * vh);
      Object.assign(video.style, {
        width: `${100 / current.w}%`,
        height: `${100 / current.h}%`,
        left: `${(-current.x / current.w) * 100}%`,
        top: `${(-current.y / current.h) * 100}%`,
      });
      const sw = stage.clientWidth;
      const sh = stage.clientHeight;
      if (!sw || !sh) return;
      const wide = sw / sh > ratio;
      win.style.width = `${wide ? sh * ratio : sw}px`;
      win.style.height = `${wide ? sh : sw / ratio}px`;
    };
    video.addEventListener('loadedmetadata', fit);
    const observer = root.ResizeObserver ? new root.ResizeObserver(fit) : null;
    if (observer) observer.observe(stage);
    box.disposeCrop = () => {
      video.removeEventListener('loadedmetadata', fit);
      if (observer) observer.disconnect();
    };
    fit();
    return box;
  };

  root.LingoClips = { url, prepare, playRange, applyCrop, chooseForReview };
}(typeof self !== 'undefined' ? self : this));
