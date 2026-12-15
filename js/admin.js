// ── FIREBASE ──
const auth=firebase.auth(), db=window.db || firebase.firestore();

// --- DOM HELPERS ---

function cropWhitespace(file) {
  return new Promise((resolve) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const canvas = document.createElement('canvas');
      canvas.width = img.width; canvas.height = img.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const data = imgData.data;
      let minX = canvas.width, minY = canvas.height, maxX = 0, maxY = 0;
      let hasContent = false;
      // Fondo: si la imagen tiene transparencia se recorta solo por transparencia (así un
      // logo con letras blancas sobre fondo transparente no pierde esas letras). Si es
      // opaca (JPG, PNG con fondo), el fondo es el color de las esquinas, normalmente blanco.
      let transparentPx = 0;
      for (let i = 3; i < data.length; i += 4) { if (data[i] < 10) transparentPx++; }
      const hasAlpha = transparentPx > (data.length / 4) * 0.02;
      const corners = [0, (canvas.width - 1) * 4, (canvas.height - 1) * canvas.width * 4, (canvas.height * canvas.width - 1) * 4];
      const bgR = Math.round(corners.reduce((s, c) => s + data[c], 0) / 4);
      const bgG = Math.round(corners.reduce((s, c) => s + data[c+1], 0) / 4);
      const bgB = Math.round(corners.reduce((s, c) => s + data[c+2], 0) / 4);
      for (let y = 0; y < canvas.height; y++) {
        for (let x = 0; x < canvas.width; x++) {
          const i = (y * canvas.width + x) * 4;
          const isBg = hasAlpha
            ? data[i+3] < 10
            : (Math.abs(data[i]-bgR) + Math.abs(data[i+1]-bgG) + Math.abs(data[i+2]-bgB)) < 45;
          if (!isBg) {
            hasContent = true;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (!hasContent) { resolve(file); return; }
      // Margen proporcional por eje (un logo muy alargado no debe quedar con mucho aire arriba/abajo)
      const padX = Math.max(4, Math.round((maxX - minX) * 0.03));
      const padY = Math.max(4, Math.round((maxY - minY) * 0.03));
      minX = Math.max(0, minX - padX); minY = Math.max(0, minY - padY);
      maxX = Math.min(canvas.width, maxX + padX); maxY = Math.min(canvas.height, maxY + padY);
      const cw = maxX - minX, ch = maxY - minY;
      const cCanvas = document.createElement('canvas');
      cCanvas.width = cw; cCanvas.height = ch;
      cCanvas.getContext('2d').drawImage(canvas, minX, minY, cw, ch, 0, 0, cw, ch);
      cCanvas.toBlob(blob => resolve(new File([blob], file.name, { type: file.type || 'image/png' })), file.type || 'image/png', 0.95);
    };
    img.onerror = () => resolve(file);
    img.src = url;
  });
}

// Lado máximo (px) de cada tipo de imagen tras la subida: las fotos de móvil/cámara
// pesan varios MB y se muestran a 200-700 px, así que se reducen antes de subirlas.
const MAX_SIDE_BY_FOLDER = { news: 1600, club: 1600, players: 900, staff: 800, sponsors: 600, escudos: 300 };

function resizeImageFile(file, maxSide, quality = 0.85) {
  return new Promise((resolve) => {
    if (file.type === 'image/gif') { resolve(file); return; } // se respeta la animación
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
      if (scale === 1 && file.size < 300 * 1024) { resolve(file); return; } // ya es ligera
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);
      // Si hay píxeles transparentes se conserva el formato con transparencia (PNG/WebP); si no, JPEG ligero.
      let hasAlpha = false;
      if (file.type !== 'image/jpeg') {
        const px = ctx.getImageData(0, 0, w, h).data;
        for (let i = 3; i < px.length; i += 4) { if (px[i] < 250) { hasAlpha = true; break; } }
      }
      const outType = (file.type === 'image/jpeg' || !hasAlpha) ? 'image/jpeg' : file.type;
      canvas.toBlob((blob) => {
        if (!blob || (scale === 1 && blob.size >= file.size)) { resolve(file); return; }
        const ext = outType === 'image/jpeg' ? 'jpg' : (outType === 'image/webp' ? 'webp' : 'png');
        resolve(new File([blob], file.name.replace(/\.[^.]+$/, '') + '.' + ext, { type: outType }));
      }, outType, quality);
    };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(file); };
    img.src = url;
  });
}

// Borra de Storage el archivo al que apunta una URL de este bucket (best-effort).
// Así la foto de una persona o patrocinador eliminado no sigue accesible públicamente.
// Solo toca archivos de la carpeta esperada (news/, players/, staff/, sponsors/).
async function deleteStorageFileByUrl(url, folder) {
  try {
    if (!url || !window.storage) return;
    const u = new URL(url);
    if (u.hostname !== 'firebasestorage.googleapis.com') return;
    const m = u.pathname.match(/\/o\/([^/]+)$/);
    if (!m || decodeURIComponent(m[1]).indexOf(folder + '/') !== 0) return;
    await window.storage.refFromURL(url.split('?')[0]).delete();
  } catch (e) {
    console.warn('[admin] No se pudo borrar el archivo de Storage:', e && (e.code || e.message));
  }
}

const ALLOWED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const MAX_IMAGE_SIZE = 5 * 1024 * 1024; // debe coincidir con storage.rules

async function uploadImageToStorage(fileInputId, progressId, folder) {
  const fileInput = document.getElementById(fileInputId);
  let file = fileInput?.files[0];
  if (!file) return null;
  if (!window.storage) {
    toast('Firebase Storage no está inicializado.', 'error');
    return null;
  }
  if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
    toast('Formato no permitido. Usa PNG, JPG, WEBP o GIF.', 'error');
    return null;
  }
  if (file.size > MAX_IMAGE_SIZE) {
    toast('La imagen pesa demasiado (máx. 5MB).', 'error');
    return null;
  }

  if(folder === 'sponsors') {
    try { file = await cropWhitespace(file); } catch(e) {}
  }
  try { file = await resizeImageFile(file, MAX_SIDE_BY_FOLDER[folder] || 1600); } catch(e) {}
  
  const progressDiv = document.getElementById(progressId);
  if(progressDiv) progressDiv.style.display = 'block';
  try {
    const ext = file.name.split('.').pop();
    const filename = `${folder}/${Date.now()}_${Math.random().toString(36).substring(2,8)}.${ext}`;
    const ref = window.storage.ref().child(filename);
    await ref.put(file);
    const url = await ref.getDownloadURL();
    if(progressDiv) progressDiv.style.display = 'none';
    return url;
  } catch(e) {
    if(progressDiv) progressDiv.style.display = 'none';
    toast('Error subiendo imagen: ' + e.message, 'error');
    throw e;
  }
}

function createEl(tag, attrs = {}, text = '') {
  const el = document.createElement(tag);
  for(let k in attrs) {
    if(k === 'className') el.className = attrs[k];
    else if(k.startsWith('data-')) el.setAttribute(k, attrs[k]);
    else if(k === 'style') el.style.cssText = attrs[k];
    else el[k] = attrs[k];
  }
  if(text) el.textContent = text;
  return el;
}
function appendChildren(parent, children) {
  children.forEach(c => { if(c) parent.appendChild(c); });
  return parent;
}
function createIcon(name) {
  const i = document.createElement('i');
  i.setAttribute('data-feather', name);
  return i;
}

// --- AUTO LOGOUT & TIMEOUTS ---
let logoutTimer;
function resetLogoutTimer() {
  clearTimeout(logoutTimer);
  // 30 mins = 1800000 ms
  logoutTimer = setTimeout(() => {
    if (auth && auth.currentUser) {
      auth.signOut();
      alert('Sesión cerrada por inactividad.');
    }
  }, 1800000);
}
['mousemove', 'keydown', 'scroll', 'touchstart'].forEach(evt => 
  document.addEventListener(evt, resetLogoutTimer, { passive: true })
);
resetLogoutTimer();

// ── LEVENSHTEIN — solo para comparar, nunca para guardar ──
function levenshtein(a,b){
  const m=a.length,n=b.length;
  const dp=Array.from({length:m+1},(_,i)=>Array.from({length:n+1},(_,j)=>i===0?j:j===0?i:0));
  for(let i=1;i<=m;i++) for(let j=1;j<=n;j++)
    dp[i][j]=a[i-1]===b[j-1]?dp[i-1][j-1]:1+Math.min(dp[i-1][j],dp[i][j-1],dp[i-1][j-1]);
  return dp[m][n];
}
function similarity(a,b){
  const maxLen=Math.max(a.length,b.length);
  if(maxLen===0)return 1;
  return(maxLen-levenshtein(a,b))/maxLen;
}

// ── ADMIN LOGIC ──
const AdminLogic={
  config:{pointsWin:2,pointsDraw:1,pointsLoss:0},

  // ─────────────────────────────────────────────────────────────────────
  // parseJourneyText: extrae partidos del texto pegado.
  //
  // REGLA DE NOMBRES:
  //   - home / away se guardan aquí con el nombre ORIGINAL del texto (trimmed).
  //     normalizeTeamName() no se aplica en este parser.
  //   - La corrección de nombres contra la lista maestra pasa DESPUÉS, en
  //     checkDuplicatesAndProceed()/processStandingsInput() (admin.js):
  //       · findExactMaster()   → variante exacta (puntos/mayúsculas) → se
  //         corrige SIEMPRE en silencio al nombre oficial, sin preguntar.
  //       · findSimilarMaster() → variante parecida pero no exacta → se
  //         pregunta al admin con el modal de duplicados.
  // ─────────────────────────────────────────────────────────────────────
  // ── Formato "bloque VS" (variantes vistas en la misma web de origen) ──
  // A) VS / Equipo / marcador-o-guion / Equipo / marcador-o-guion / fecha / hora / sede / Pending / Not available / L / V
  // B) Vs / Equipo / - / Equipo / - / - / - / "N - N" / fecha / hora / sede
  // C) VS / Equipo / - / Equipo / N / - / N / fecha / hora / sede / Finalizado / STREAMING / L / V
  //    (variante actual, sept-2026: el marcador va en 3 líneas sueltas justo
  //    después del enfrentamiento, en vez de en una sola línea "N - N")
  // Las tres empiezan igual (VS, equipo, guion, equipo), así que se detectan
  // con la misma firma. La extracción no asume una longitud de bloque fija:
  // busca la fecha DD/MM/YYYY hacia delante y, de paso, un marcador explícito
  // — como línea única "N - N" (B) o como trío de líneas N / - / N (C) —
  // si aparece; todo lo demás (Pending/Not available/Finalizado/STREAMING/L/V/etc.) se ignora.
  _isVsBlockFormat(lines){
    for(let i=0;i<lines.length;i++){
      if(lines[i].toUpperCase()==='VS' && lines[i+2]==='-' && lines[i+3]) return true;
    }
    return false;
  },

  _extractVsBlocks(lines){
    const IGNORE_LINE=/^(pending|not available|l|v|acta)$/i;

    // Primera fecha válida de todo el texto pegado: sirve para inferir el
    // día de los partidos que la web de origen deja sin fecha (normalmente
    // porque tampoco tienen horario fijado todavía). Se usa el domingo de
    // esa misma semana, ya que es el día por defecto de la jornada.
    let fallbackDate=null;
    for(const line of lines){
      if(/^\d{2}\/\d{2}\/\d{4}$/.test(line)){
        const [d,m,y]=line.split('/').map(Number);
        const dt=new Date(y,m-1,d);
        dt.setDate(dt.getDate()+((7-dt.getDay())%7)); // avanzar al domingo de esa semana
        const pad=n=>String(n).padStart(2,'0');
        fallbackDate=`${pad(dt.getDate())}/${pad(dt.getMonth()+1)}/${dt.getFullYear()}`;
        break;
      }
    }

    const blocks=[];
    for(let i=0;i<lines.length;i++){
      if(lines[i].toUpperCase()!=='VS') continue;
      const home=lines[i+1]||'';
      const away=lines[i+3]||'';
      if(!home||!away||IGNORE_LINE.test(home)||IGNORE_LINE.test(away)) continue;

      // Buscar la fecha y, de paso, el marcador explícito allí donde aparezca:
      // como línea única "N - N" (variante B) o como trío N / - / N (variante C).
      // Guardamos también dónde termina el marcador: cuando la web de origen
      // no trae fecha, la hora y la sede vienen justo después de él.
      let dateIdx=-1, explicitScore=null, scoreEndIdx=-1;
      const searchLimit=Math.min(i+16, lines.length);
      for(let k=i+4;k<searchLimit;k++){
        if(/^\d{2}\/\d{2}\/\d{4}$/.test(lines[k])){ dateIdx=k; break; }
        const sm=lines[k].match(/^(\d+)\s*-\s*(\d+)$/);
        if(sm){ explicitScore={home:parseInt(sm[1],10), away:parseInt(sm[2],10)}; scoreEndIdx=k+1; continue; }
        if(/^\d+$/.test(lines[k]) && lines[k+1]==='-' && /^\d+$/.test(lines[k+2]||'')){
          explicitScore={home:parseInt(lines[k],10), away:parseInt(lines[k+2],10)};
          scoreEndIdx=k+3;
          k+=2;
        }
      }

      // Sin fecha localizable en el bloque: si hay una fecha de referencia
      // en la jornada, se usa el domingo de esa semana (no se descarta el
      // partido). Sin ninguna fecha en todo el texto no hay forma de saber
      // a qué jornada pertenece, así que ahí sí se ignora.
      let dateLine, timeIdx;
      if(dateIdx!==-1){ dateLine=lines[dateIdx]; timeIdx=dateIdx+1; }
      else if(fallbackDate && scoreEndIdx!==-1){ dateLine=fallbackDate; timeIdx=scoreEndIdx; }
      else continue;

      const timeLine=lines[timeIdx]||'';
      const venueLine=lines[timeIdx+1]||'';
      const timeOk=/^\d{2}:\d{2}$/.test(timeLine);

      let homeGoals=0, awayGoals=0, isPlayed=false;
      if(explicitScore){
        // "0 - 0" es el placeholder de partido no jugado en esta web (un 0-0 real no existe en balonmano)
        if(explicitScore.home===0 && explicitScore.away===0){ isPlayed=false; }
        else { homeGoals=explicitScore.home; awayGoals=explicitScore.away; isPlayed=true; }
      }

      blocks.push({
        atLine:i,
        home:home.trim(),
        away:away.trim(),
        date:dateLine,
        time:timeOk ? timeLine : 'Pendiente',
        venue:(venueLine && !IGNORE_LINE.test(venueLine)) ? venueLine : 'Pabellon',
        score:isPlayed ? `${homeGoals}-${awayGoals}` : 'vs',
        status:isPlayed ? 'Finalizado' : 'Programado'
      });
    }
    return blocks;
  },

  _parseVsBlockText(lines, journeyNumber){
    const j=parseInt(journeyNumber,10)||1;
    return this._extractVsBlocks(lines).map(b=>({
      journey:j, date:b.date, time:b.time, venue:b.venue,
      home:b.home, away:b.away, score:b.score, status:b.status
    }));
  },

  // ── Formato "tabla" (nov-2026) ──
  // Cabecera "Equipos / Marcador / Fecha / Lugar" y, por partido:
  //   iniciales / Equipo local / iniciales / Equipo visitante /
  //   "35 - 24 ⇥ domingo, 22 de noviembre · 12:15 ⇥ [Sede](enlace de Google Maps)"
  // La fecha viene en texto y SIN año, así que el año se deduce de la temporada
  // (ago-dic = primer año, ene-jul = segundo) y, si trae el día de la semana,
  // se comprueba que coincida. Las iniciales (1-3 mayúsculas) se descartan.
  _MONTHS_ES:{enero:1,febrero:2,marzo:3,abril:4,mayo:5,junio:6,julio:7,agosto:8,septiembre:9,setiembre:9,octubre:10,noviembre:11,diciembre:12},
  _WEEKDAYS_ES:{domingo:0,lunes:1,martes:2,miercoles:3,jueves:4,viernes:5,sabado:6},

  _matchDateText(line){
    const plain=String(line).normalize('NFD').replace(/[̀-ͯ]/g,'').toLowerCase();
    const m=plain.match(/(?:\b(domingo|lunes|martes|miercoles|jueves|viernes|sabado)\b[,\s]*)?\b(\d{1,2})\s+de\s+(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)\b(?:\s+de\s+(\d{4}))?/);
    if(!m) return null;
    return {weekday:m[1]?this._WEEKDAYS_ES[m[1]]:null, day:parseInt(m[2],10), month:this._MONTHS_ES[m[3]], year:m[4]?parseInt(m[4],10):null};
  },

  _inferYear(d,season){
    if(d.year) return d.year;
    const sm=String(season||'').match(/(\d{4})/);
    const base=sm ? (d.month>=8 ? parseInt(sm[1],10) : parseInt(sm[1],10)+1) : new Date().getFullYear();
    if(d.weekday===null) return base;
    for(const y of [base,base+1,base-1]){
      const dt=new Date(y,d.month-1,d.day);
      if(dt.getMonth()===d.month-1 && dt.getDay()===d.weekday) return y;
    }
    return base;
  },

  _isTableResultsFormat(lines){
    return lines.some(l=>this._matchDateText(l) && (/\t/.test(l) || /\]\(/.test(l) || /^\d+\s*[-–]\s*\d+/.test(l)));
  },

  _parseTableResults(lines, journeyNumber, opts){
    const j=parseInt(journeyNumber,10)||1;
    const season=opts && opts.season;
    const INITIALS=/^[A-ZÁÉÍÓÚÑÜ]{1,3}$/;
    const SCORE_ONLY=/^\d+\s*[-–]\s*\d+$/;
    const HEADER=/^equipos?\b.*\bmarcador\b/i;
    const pad=n=>String(n).padStart(2,'0');
    const rows=[]; let pending=[];

    for(const line of lines){
      const dt=this._matchDateText(line);
      const link=line.match(/\[([^\]]*)\]\([^)]*\)/);
      if(!dt && !link){ pending.push(line); continue; }

      const names=pending.filter(l=>!INITIALS.test(l) && !SCORE_ONLY.test(l) && !HEADER.test(l));
      const prevScore=pending.slice().reverse().find(l=>SCORE_ONLY.test(l));
      pending=[];
      if(names.length<2) continue; // fila incompleta: sin los dos equipos no se puede guardar
      const home=names[names.length-2], away=names[names.length-1];

      const rest=line.replace(/\[[^\]]*\]\([^)]*\)/g,' ');
      let venue=link?link[1].trim():'';
      if(!venue){ const cols=line.split(/\t+/).map(s=>s.trim()); if(cols.length>=3) venue=cols[2]; }

      const sm=rest.match(/^\s*(\d+)\s*[-–]\s*(\d+)/) || (prevScore && prevScore.match(/^(\d+)\s*[-–]\s*(\d+)$/));
      let score='vs', status='Programado';
      if(sm){
        const a=parseInt(sm[1],10), b=parseInt(sm[2],10);
        if(!(a===0 && b===0)){ score=`${a}-${b}`; status='Finalizado'; } // "0 - 0" = no jugado
      }

      const tm=rest.match(/(\d{1,2}):(\d{2})/);
      let time='Pendiente';
      if(tm){ const h=parseInt(tm[1],10), mi=parseInt(tm[2],10); if(!(h===0 && mi===0)) time=`${pad(h)}:${pad(mi)}`; }

      let date=null, ts=null;
      if(dt){ const y=this._inferYear(dt,season); date=`${pad(dt.day)}/${pad(dt.month)}/${y}`; ts=new Date(y,dt.month-1,dt.day); }
      rows.push({journey:j, date, ts, time, venue:venue||'Pabellon', home:home.trim(), away:away.trim(), score, status});
    }

    // Partidos sin fecha: domingo de la semana de la primera fecha conocida (como en los otros formatos)
    const first=rows.find(r=>r.ts);
    let fallback=null;
    if(first){
      const dt=new Date(first.ts); dt.setDate(dt.getDate()+((7-dt.getDay())%7));
      fallback=`${pad(dt.getDate())}/${pad(dt.getMonth()+1)}/${dt.getFullYear()}`;
    }
    return rows.filter(r=>r.date||fallback).map(r=>({journey:r.journey, date:r.date||fallback, time:r.time, venue:r.venue, home:r.home, away:r.away, score:r.score, status:r.status}));
  },

  parseJourneyText(text,journeyNumber=1,opts={}){
    const lines=text.split('\n').map(l=>l.trim()).filter(l=>l.length>0);
    if(this._isVsBlockFormat(lines)) return this._parseVsBlockText(lines, journeyNumber);
    if(this._isTableResultsFormat(lines)) return this._parseTableResults(lines, journeyNumber, opts);
    const matches=[];let currentJourney=journeyNumber,currentDate='',currentTime='',currentVenue='';
    for(let i=0;i<lines.length;i++){
      const line=lines[i];
      const jM=line.match(/jornada\s*(\d+)/i);if(jM){currentJourney=parseInt(jM[1]);continue;}
      if(line.match(/\d{2}\/\d{2}\/\d{4}/)){currentDate=line.match(/\d{2}\/\d{2}\/\d{4}/)[0];continue;}
      if(line.match(/^\d{2}:\d{2}$/)){currentTime=line;if(lines[i+1]&&!lines[i+1].includes('-')&&!lines[i+1].match(/acta/i)){currentVenue=lines[i+1];i++;}continue;}
      if(line.match(/^\d+\s*[-\u2013]\s*\d+$/) || line.toLowerCase() === 'vs' || line === '-' || line === '\u2013'){
        const score=(line.match(/^\d+\s*[-\u2013]\s*\d+$/)) ? line.replace('\u2013','-') : 'vs';
        let hIdx=i-1;while(hIdx>=0&&(lines[hIdx].match(/acta/i)||lines[hIdx].match(/\d{2}\/\d{2}\/\d{4}/)||lines[hIdx].match(/^\d{2}:\d{2}$/))){hIdx--;}
        const teamHome=lines[hIdx]||'Equipo Local';
        let aIdx=i+1;while(aIdx<lines.length&&(lines[aIdx].match(/acta/i)||!lines[aIdx].trim())){aIdx++;}
        const teamAway=lines[aIdx]||'Equipo Visitante';
        matches.push({
          journey:parseInt(currentJourney),
          date:currentDate||'Pendiente',
          time:currentTime||'Pendiente',
          venue:currentVenue||'Pabellon',
          // ✅ Nombre original completo — NO se normaliza aquí
          home: teamHome.trim(),
          away: teamAway.trim(),
          score,
          status: score === 'vs' ? 'Programado' : 'Finalizado'
        });
      }
    }
    return matches;
  },

  // Formato nuevo de clasificación (confirmado contra las cabeceras reales de
  // resultadosbalonmano.isquad.es: Posición, Equipo, Racha(5), PT, PJ, PG, PE, PP, GF, GC, DIF).
  // Cada equipo es un bloque:
  //   Pos / Equipo / 5 datos de "racha" (se ignoran) / "PT" tipo "N : N" (se ignora,
  //   los puntos se recalculan con las reglas del club) / "PJ\tPG" / "PG%" / PE / "PE%" /
  //   PP / "PP%" / GF / "GF Gol/partido" / GC / "GC Gol/partido" / DIF (se ignora)
  // Se detecta buscando una línea de solo número seguida, 7 líneas más abajo,
  // de un marcador "N : N" — firma que no aparece en la tabla de una sola
  // línea por equipo del formato antiguo.
  _isNewClassificationFormat(lines){
    for(let i=0;i<lines.length;i++){
      if(/^\d+$/.test(lines[i]) && /^\d+\s*:\s*\d+$/.test(lines[i+7]||'')) return true;
    }
    return false;
  },

  _parseNewClassificationFormat(lines){
    const toNum=(s)=>{ const n=parseInt(s,10); return isNaN(n) ? 0 : n; };
    const standings=[];
    let i=0;
    while(i<lines.length){
      if(!/^\d+$/.test(lines[i])){ i++; continue; }
      const pos=parseInt(lines[i],10);
      const team=lines[i+1]||'';
      if(!team || !/^\d+\s*:\s*\d+$/.test(lines[i+7]||'')){ i++; continue; }

      // "PJ\tPG" suelen venir en la misma línea (celdas estrechas pegadas al copiar)
      const pjPg=(lines[i+8]||'').split(/\t+/).map(s=>s.trim()).filter(Boolean);
      const pj=toNum(pjPg[0]);
      const pg=pjPg.length>=2 ? toNum(pjPg[1]) : 0;
      const pe=toNum(lines[i+10]);
      const pp=toNum(lines[i+12]);
      const gf=toNum(lines[i+14]);
      const gc=toNum(lines[i+16]);

      standings.push({
        pos,
        team: team.trim(),
        pj, pg, pe, pp, gf, gc,
        // Puntos recalculados con la fórmula del club (no el ambiguo "PT" de la web de origen)
        pts: pg*this.config.pointsWin + pe*this.config.pointsDraw + pp*this.config.pointsLoss
      });

      // saltar hasta la siguiente línea que sea un número de posición
      let j=i+18;
      while(j<lines.length && !/^\d+$/.test(lines[j])) j++;
      i=j;
    }
    return standings.sort((a,b)=>a.pos-b.pos);
  },

  parseStandingsTable(text){
    const lines=text.split('\n').map(l=>l.trim()).filter(l=>l.length>0);
    if(this._isNewClassificationFormat(lines)) return this._parseNewClassificationFormat(lines);
    const standings=[];
    lines.forEach(line=>{
      const parts=line.split(/\t|\s{2,}/);
      if(parts.length>=8){const pos=parseInt(parts[0]);const pts=parseInt(parts[parts.length-1]);const pj=parseInt(parts[2]);
      // ✅ Nombre original completo desde el texto pegado
      if(!isNaN(pos)&&parts[1])standings.push({pos,team:parts[1].trim(),pj,pg:parseInt(parts[3])||0,pe:parseInt(parts[4])||0,pp:parseInt(parts[5])||0,gf:parseInt(parts[6])||0,gc:parseInt(parts[7])||0,pts});}
    });
    return standings.sort((a,b)=>a.pos-b.pos);
  },

  // Variante "bloque VS" del calendario completo: igual que _parseVsBlockText
  // pero sin número de jornada fijo — lo toma de las cabeceras "JORNADA N" o
  // "matchday / N (fecha)" que debe traer el texto pegado para separar cada semana.
  _parseVsBlockCalendar(lines){
    const headers=[]; // {atLine, journey}
    for(let i=0;i<lines.length;i++){
      const jHeader=lines[i].match(/JORNADA\s*(\d+)/i);
      if(jHeader){ headers.push({atLine:i, journey:parseInt(jHeader[1],10)}); continue; }
      if(/^matchday$/i.test(lines[i])){
        const num=(lines[i+1]||'').match(/^(\d+)/);
        if(num) headers.push({atLine:i, journey:parseInt(num[1],10)});
      }
    }
    const blocks=this._extractVsBlocks(lines);
    const teamsSet=new Set();
    const matches=blocks.map(b=>{
      let journey=1;
      for(const h of headers){ if(h.atLine<=b.atLine) journey=h.journey; else break; }
      teamsSet.add(b.home); teamsSet.add(b.away);
      return { journey, date:b.date, time:b.time, home:b.home, away:b.away, score:b.score, venue:b.venue, status:b.status };
    });
    return { matches, teams: Array.from(teamsSet).sort() };
  },

  parseCalendarText(text){
    try {
      const lines=text.split('\n').map(l=>l.trim()).filter(l=>l.length>0);
      if(this._isVsBlockFormat(lines)) return this._parseVsBlockCalendar(lines);
      const matches=[];let currentJourney=1,currentDate='';
      const teamsSet=new Set();

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        
        const journeyMatch = line.match(/JORNADA\s*(\d+)(?:\s*\(([^)]+)\))?/i);
        if (journeyMatch) {
          currentJourney = parseInt(journeyMatch[1], 10);
          currentDate = journeyMatch[2] ? journeyMatch[2].trim() : 'Pendiente';
          continue;
        }
        
        if (line.toUpperCase().startsWith('VS')) {
          const home    = lines[i + 1] || '';
          const away    = lines[i + 3] || '';
          const rawScore= lines[i + 7] || '';
          const rawTime = lines[i + 8] || '';
          const venue   = lines[i + 9] || '';
          
          let score = 'vs';
          let time = 'Pendiente';
          if (rawScore && rawScore !== '0 - 0' && rawScore !== '0-0') {
            score = rawScore.replace(/\s+/g, '');
          }
          if (rawTime && rawTime !== '0:00') {
            time = rawTime;
          }
          
          if (home) teamsSet.add(home.trim());
          if (away) teamsSet.add(away.trim());
          
          matches.push({
            journey: currentJourney,
            date: currentDate,
            time: time,
            home: home.trim() || 'Equipo Local',
            away: away.trim() || 'Equipo Visitante',
            score: score,
            venue: venue.trim() || 'Pabellon',
            status: score === 'vs' ? 'Programado' : 'Finalizado'
          });
          
          i += 9;
        }
      }
      
      return { matches, teams: Array.from(teamsSet).sort() };
    } catch(e) {
      console.error('[parseCalendarText] Error al parsear el texto del calendario:', e);
      return { matches: [], teams: [] };
    }
  },

  // normalizeTeamName: SOLO para comparaciones internas.
  // NUNCA usar el valor devuelto para guardar en Firestore.
  normalizeTeamName(name){
    if(!name)return'';
    return name.toUpperCase()
      .replace(/\./g,'')
      .replace(/\s+/g,' ')
      .trim();
  },

  getMatchKey(match){
    // Solo para deduplicación interna — no guarda nada
    return`${match.journey}-${this.normalizeTeamName(match.home)}-${this.normalizeTeamName(match.away)}`;
  },

  calculateStandings(allResults, masterTeams=[]){
    const teams={};
    if (masterTeams && masterTeams.length) {
      masterTeams.forEach(t => {
        teams[t] = this.createNewTeamEntry(t);
      });
    }
    allResults.forEach(m=>{
      if(!m.score)return;
      const parts=m.score.split('-').map(g=>g.trim());
      if(parts.length!==2)return;
      const gHome=parseInt(parts[0],10);
      const gAway=parseInt(parts[1],10);
      if(isNaN(gHome)||isNaN(gAway))return; // Ignorar partidos no jugados o sin marcador numérico en la tabla de clasificación
      
      if(!teams[m.home])teams[m.home]=this.createNewTeamEntry(m.home);
      if(!teams[m.away])teams[m.away]=this.createNewTeamEntry(m.away);
      const tH=teams[m.home],tA=teams[m.away];
      tH.pj++;tA.pj++;tH.gf+=gHome;tH.gc+=gAway;tA.gf+=gAway;tA.gc+=gHome;
      if(gHome>gAway){tH.pg++;tH.pts+=this.config.pointsWin;tA.pp++;tA.pts+=this.config.pointsLoss;}
      else if(gHome<gAway){tA.pg++;tA.pts+=this.config.pointsWin;tH.pp++;tH.pts+=this.config.pointsLoss;}
      else{tH.pe++;tH.pts+=this.config.pointsDraw;tA.pe++;tA.pts+=this.config.pointsDraw;}
    });
    return Object.values(teams).sort((a,b)=>{if(b.pts!==a.pts)return b.pts-a.pts;const dA=a.gf-a.gc,dB=b.gf-b.gc;if(dB!==dA)return dB-dA;return a.team.localeCompare(b.team);}).map((t,i)=>({...t,pos:i+1}));
  },

  createNewTeamEntry(name){return{team:name,pj:0,pg:0,pe:0,pp:0,gf:0,gc:0,pts:0};},

  mergeResults(oldResults,newResults){
    if(!newResults||newResults.length===0)return oldResults||[];
    const journeysToReplace=new Set(newResults.map(m=>Number(m.journey||1)));
    const filtered=(oldResults||[]).filter(m=>!journeysToReplace.has(Number(m.journey||1)));
    return[...filtered,...newResults].sort((a,b)=>a.journey-b.journey);
  },

  generateCategoryData(name,competition,season,results,standings,teams){
    // ✅ Se guarda siempre el nombre ORIGINAL (con puntos, mayúsculas tal cual).
    // normalizeTeamName() solo se usa aquí para comprobar si ya existe una
    // variante equivalente — nunca para decidir qué texto se guarda, porque
    // si no, un equipo como "TOLOSA C.F. ESKUBALOIA" acaba duplicado como
    // "TOLOSA CF ESKUBALOIA" (sin puntos) cada vez que se guarda.
    const finalTeams = [...(teams || [])];
    const hasEquivalent = (raw) => finalTeams.some(t => AdminLogic.normalizeTeamName(t) === AdminLogic.normalizeTeamName(raw));
    const addIfNew = (raw) => { if (raw && !hasEquivalent(raw)) finalTeams.push(raw); };

    if (results && results.length) {
      results.forEach(r => { addIfNew(r.home); addIfNew(r.away); });
    }
    if (standings && standings.length) {
      standings.forEach(s => addIfNew(s.team));
    }
    return{name,competition,season,lastUpdate:new Date().toISOString(),results,standings,teams:finalTeams.filter(Boolean)};
  }
};

// ── TOAST ──
function toast(msg,type='info'){
  const el=document.createElement('div');el.className=`toast toast-${type}`;
  const icons={success:'check-circle',error:'alert-circle',info:'info',warning:'alert-triangle'};
  el.innerHTML=`<i data-feather="${icons[type]||'info'}" style="width:16px;height:16px;flex-shrink:0;"></i> ${msg}`;
  document.getElementById('toast-container').appendChild(el);feather.replace();
  setTimeout(()=>{el.style.opacity='0';el.style.transform='translateX(100%)';el.style.transition='all .3s';setTimeout(()=>el.remove(),300);},4000);
}

const sectionTitles={dashboard:'Dashboard',noticias:'Noticias',mensajes:'Mensajes',imagenes:'Imagenes',resultados:'Resultados',clasificacion:'Clasificacion',equipos:'Equipos',jugadores:'Jugadores',patrocinadores:'Patrocinadores',baseteams:'Equipos de Base'};

function showSection(name){
  document.querySelectorAll('.section').forEach(s=>s.classList.remove('active'));
  document.querySelectorAll('.nav-item').forEach(n=>n.classList.remove('active'));
  document.getElementById('section-'+name)?.classList.add('active');
  document.querySelector(`[data-section="${name}"]`)?.classList.add('active');
  document.getElementById('page-title').textContent=sectionTitles[name]||name;
  if(name==='noticias')loadNewsList();
  if(name==='mensajes')loadMessages();
  if(name==='resultados')loadCompetitionData();
  if(name==='clasificacion')loadStandings();
  if(name==='equipos')loadTeams();
  if(name==='jugadores'){loadPlayers();loadStaffAdmin();}
  if(name==='patrocinadores')loadSponsors();
  if(name==='baseteams')loadBaseTeams();
  if(name==='imagenes')renderImageGallery();
  closeSidebar();
}

function toggleSidebar(){document.getElementById('sidebar').classList.toggle('open');document.getElementById('sidebar-overlay').classList.toggle('visible');}
function closeSidebar(){document.getElementById('sidebar').classList.remove('open');document.getElementById('sidebar-overlay').classList.remove('visible');}

// ── AUTH ──
function showLoginError(msg){
  const err=document.getElementById('login-error');
  err.textContent=msg;
  err.style.display='block';
  err.scrollIntoView({block:'nearest'});
}

// Traduce los errores de Firebase a un mensaje claro. Nunca devuelve vacío:
// si el error no está previsto, enseña el código para poder buscarlo.
function loginErrorMessage(e){
  if(typeof firebase==='undefined'||typeof firebase.auth!=='function')
    return 'No se ha podido cargar Firebase. Revisa la conexión o desactiva el bloqueador de anuncios y recarga la página.';
  let code=e?.code||'';
  const raw=String(e?.message||'');
  // Esta versión del SDK devuelve como "internal-error" algunas respuestas nuevas del servidor.
  if(raw.includes('INVALID_LOGIN_CREDENTIALS'))code='auth/invalid-login-credentials';
  const credenciales='Email o contraseña incorrectos, o esa cuenta no tiene contraseña. Usa «¿Olvidaste tu contraseña?» para crear una nueva.';
  const messages={
    'auth/invalid-login-credentials':credenciales,
    'auth/invalid-credential':credenciales,
    'auth/wrong-password':credenciales,
    'auth/user-not-found':credenciales,
    'auth/invalid-email':'El email no está bien escrito.',
    'auth/missing-email':'Escribe tu email.',
    'auth/user-disabled':'Esta cuenta está deshabilitada en Firebase.',
    'auth/too-many-requests':'Demasiados intentos. Espera unos minutos y vuelve a probar.',
    'auth/network-request-failed':'Error de red: no se ha podido conectar con Firebase. Revisa la conexión o el bloqueador de anuncios.',
    'auth/operation-not-allowed':'Este método de acceso está desactivado en Firebase (Authentication → Método de acceso).',
    'auth/unauthorized-domain':'Este dominio no está autorizado en Firebase (Authentication → Configuración → Dominios autorizados).',
    'auth/popup-blocked':'El navegador ha bloqueado la ventana de Google. Permite las ventanas emergentes para esta web y vuelve a probar.',
    'auth/popup-closed-by-user':'Se ha cerrado la ventana de Google antes de terminar.',
    'auth/cancelled-popup-request':'Ya había otra ventana de Google abierta. Vuelve a probar.',
    'auth/web-storage-unsupported':'El navegador bloquea el almacenamiento que necesita el inicio de sesión. Permite las cookies para esta web.'
  };
  return messages[code]||('No se ha podido iniciar sesión ('+(code||raw||'error desconocido')+').');
}

// Los mensajes de contacto solo los puede leer el administrador: sirven para
// saber si la cuenta tiene permiso según las reglas de Firestore.
// Devuelve 'ok', 'denied' o 'unknown' (sin respuesta clara, p. ej. sin red).
async function checkAdminAccess(){
  let timer;
  try{
    await Promise.race([
      db.collection('messages').limit(1).get({source:'server'}),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('timeout')),8000);})
    ]);
    return 'ok';
  }catch(e){
    console.error(e);
    return e.code==='permission-denied'?'denied':'unknown';
  }finally{clearTimeout(timer);}
}

auth.onAuthStateChanged(async user=>{
  if(user){
    const access=await checkAdminAccess();
    if(auth.currentUser?.uid!==user.uid)return;
    if(access==='denied'){
      await auth.signOut();
      showLoginError('Has entrado con '+(user.email||'una cuenta sin email')+', pero esa cuenta no tiene permiso de administrador.');
      return;
    }
    if(access==='unknown')toast('Has entrado, pero la base de datos no responde. Revisa la conexión y recarga.','error');
    document.getElementById('login-screen').style.display='none';
    document.getElementById('app').classList.add('visible');
    document.getElementById('user-avatar').textContent=(user.email||'?').slice(0,2).toUpperCase();
    document.getElementById('user-email-display').textContent=user.email||'';
    loadDashboardStats();
  }else{
    document.getElementById('login-screen').style.display='flex';
    document.getElementById('app').classList.remove('visible');
  }
});

async function doLogin(){
  const email=document.getElementById('login-email').value.trim(),pass=document.getElementById('login-pass').value;
  const btn=document.getElementById('login-btn'),err=document.getElementById('login-error');
  if(!email||!pass){showLoginError('Escribe el email y la contraseña.');return;}
  btn.innerHTML='<div class="spinner"></div>';btn.disabled=true;err.style.display='none';
  try{await auth.signInWithEmailAndPassword(email,pass);}
  catch(e){
    console.error(e);
    showLoginError(loginErrorMessage(e));
  }finally{btn.innerHTML='<i data-feather="log-in"></i> Entrar';btn.disabled=false;feather.replace();}
}

async function doGoogleLogin(){
  const btn=document.getElementById('google-login-btn'),err=document.getElementById('login-error');
  btn.innerHTML='<div class="spinner"></div>';btn.disabled=true;err.style.display='none';
  try {
    const provider = new firebase.auth.GoogleAuthProvider();
    await auth.signInWithPopup(provider);
  } catch(e) {
    console.error(e);
    showLoginError(loginErrorMessage(e));
  } finally {
    btn.innerHTML='<svg style="width:18px;height:18px;margin-right:8px;" viewBox="0 0 24 24"><path fill="currentColor" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/><path fill="currentColor" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path fill="currentColor" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/><path fill="currentColor" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/></svg> Iniciar sesión con Google';
    btn.disabled=false;
  }
}


async function doResetPassword(){
  const email=document.getElementById('login-email').value.trim();
  document.getElementById('login-error').style.display='none';
  if(!email){showLoginError('Escribe tu email arriba y vuelve a pulsar «¿Olvidaste tu contraseña?».');return;}
  try{
    await auth.sendPasswordResetEmail(email);
    // Firebase no avisa si el email no tiene cuenta.
    alert('Si ese email tiene cuenta en el panel, recibirás un correo para poner una contraseña nueva. Mira también en spam.');
  }catch(e){
    console.error(e);
    showLoginError(loginErrorMessage(e));
  }
}
function doLogout(){auth.signOut();}

document.addEventListener('DOMContentLoaded',()=>{
  feather.replace();
  document.getElementById('login-pass')?.addEventListener('keydown',e=>{if(e.key==='Enter')doLogin();});
});

// ── DASHBOARD ──
async function loadDashboardStats(){
  try{
    const[news,players,sponsors,messages]=await Promise.all([db.collection('news').get(),db.collection('players').get(),db.collection('sponsors').get(),db.collection('messages').get()]);
    document.getElementById('stat-noticias').textContent=news.size;
    document.getElementById('stat-jugadores').textContent=players.size;
    document.getElementById('stat-patrocinadores').textContent=sponsors.size;
    document.getElementById('stat-mensajes').textContent=messages.size;
    let totalPartidos=0;
    try{const c=await db.collection('competitions').doc('senior-masculino').get();if(c.exists)totalPartidos=(c.data().results||[]).length;}catch(e){}
    document.getElementById('stat-resultados').textContent=totalPartidos;
    const recentNews=news.docs.sort((a,b)=>(b.data().timestamp?.seconds||0)-(a.data().timestamp?.seconds||0)).slice(0,5);
    document.getElementById('dashboard-recent-news').innerHTML=recentNews.length
      ?recentNews.map(d=>`<div style="padding:.6rem 0;border-bottom:1px solid rgba(255,255,255,0.05);display:flex;justify-content:space-between;align-items:center;"><span style="font-weight:600;font-size:.82rem;color:rgba(255,255,255,0.8);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;margin-right:.5rem;">${d.data().title}</span><span class="badge badge-blue">${d.data().tag||'CLUB'}</span></div>`).join('')
      :'<div style="color:rgba(255,255,255,0.3);font-size:.82rem;text-align:center;padding:1rem;">Sin noticias todavía</div>';
  }catch(e){console.error(e);toast('No se han podido cargar los datos del panel.','error');}
}

// ── NOTICIAS ──
function updateNewsPreview(){
  document.getElementById('preview-title').textContent=document.getElementById('news-title').value||'Título de la noticia';
  document.getElementById('preview-tag').textContent=document.getElementById('news-tag').value||'CLUB';
  document.getElementById('preview-summary').textContent=document.getElementById('news-summary').value||'El resumen aparecerá aquí...';
  const image=document.getElementById('news-image').value,wrap=document.getElementById('preview-img-wrap');
  if(image&&wrap){
    if(wrap.tagName==='IMG'){wrap.src=image;}
    else{const img=document.createElement('img');img.id='preview-img-wrap';img.className='news-preview-img';img.src=image;img.onerror=()=>{img.outerHTML='<div id="preview-img-wrap" class="news-preview-img-placeholder"><i data-feather="image" style="width:32px;height:32px;"></i></div>';feather.replace();};wrap.replaceWith(img);}
  }
}
async function loadNewsList(){
  const container=document.getElementById('news-list');
  container.innerHTML='<div style="text-align:center;padding:1.5rem;"><div class="spinner" style="margin:0 auto;"></div></div>';
  try{
    const snap=await db.collection('news').orderBy('timestamp','desc').get();
    if(snap.empty){container.innerHTML='<div style="text-align:center;padding:2rem;color:rgba(255,255,255,0.3);font-size:.82rem;">No hay noticias publicadas</div>';return;}
    
    container.innerHTML = '';
    snap.docs.forEach(doc => {
      const d = doc.data();
      const div = document.createElement('div');
      div.style.cssText = "display:flex;justify-content:space-between;align-items:center;padding:1rem;background:rgba(255,255,255,0.03);border-radius:8px;margin-bottom:.5rem;";
      
      if (d.hidden) div.style.opacity = '.5';

      const infoDiv = document.createElement('div');
      const titleDiv = document.createElement('div'); titleDiv.style.cssText = "font-weight:700;color:white;margin-bottom:.25rem;"; titleDiv.textContent = d.title;
      const metaDiv = document.createElement('div'); metaDiv.style.cssText = "font-size:.8rem;color:rgba(255,255,255,0.4);display:flex;gap:1rem;";

      const dateSpan = document.createElement('span');
      const dVal = d.timestamp ? new Date(d.timestamp.seconds * 1000).toLocaleDateString() : '';
      dateSpan.textContent = dVal;

      const tagSpan = document.createElement('span');
      tagSpan.className = "badge badge-blue"; tagSpan.textContent = d.tag || '';

      metaDiv.appendChild(dateSpan); metaDiv.appendChild(tagSpan);
      if (d.hidden) {
        const hiddenSpan = document.createElement('span');
        hiddenSpan.className = "badge"; hiddenSpan.style.cssText = "background:rgba(248,113,113,0.15);color:#f87171;";
        hiddenSpan.textContent = 'Oculta';
        metaDiv.appendChild(hiddenSpan);
      }
      infoDiv.appendChild(titleDiv); infoDiv.appendChild(metaDiv);

      const actionDiv = document.createElement('div'); actionDiv.style.cssText = "display:flex;gap:.5rem;";
      const btnToggle = document.createElement('button'); btnToggle.className = "btn btn-ghost btn-sm"; btnToggle.title = d.hidden ? 'Mostrar en la web' : 'Ocultar de la web';
      btnToggle.onclick = () => toggleNewsVisibility(doc.id, !!d.hidden);
      const iconToggle = document.createElement('i'); iconToggle.setAttribute('data-feather', d.hidden ? 'eye' : 'eye-off'); btnToggle.appendChild(iconToggle);
      const btnEdit = document.createElement('button'); btnEdit.className = "btn btn-ghost btn-sm"; btnEdit.onclick = () => editNews(doc.id);
      const iconEdit = document.createElement('i'); iconEdit.setAttribute('data-feather', 'edit-2'); btnEdit.appendChild(iconEdit);
      const btnDelete = document.createElement('button'); btnDelete.className = "btn btn-danger btn-sm"; btnDelete.onclick = () => deleteNews(doc.id);
      const iconDelete = document.createElement('i'); iconDelete.setAttribute('data-feather', 'trash-2'); btnDelete.appendChild(iconDelete);

      actionDiv.appendChild(btnToggle); actionDiv.appendChild(btnEdit); actionDiv.appendChild(btnDelete);
      div.appendChild(infoDiv); div.appendChild(actionDiv);
      container.appendChild(div);
    });

    feather.replace();
  }catch(e){container.innerHTML=`<div style="color:#f87171;font-size:.8rem;padding:1rem;">Error: ${e.message}</div>`;}
}
async function saveNews(){
  const title=document.getElementById('news-title').value?.trim(),content=document.getElementById('news-content').value?.trim();
  if(!title||!content){toast('Título y contenido son obligatorios','error');return;}
  const btn=document.getElementById('news-save-btn');btn.innerHTML='<div class="spinner"></div>';btn.disabled=true;
  try {
    let imageUrl = document.getElementById('news-image').value;
    const uploadedUrl = await uploadImageToStorage('news-image-file', 'news-upload-progress', 'news');
    if (uploadedUrl) imageUrl = uploadedUrl;
    
    const data={
      title,date:document.getElementById('news-date').value,tag:document.getElementById('news-tag').value,image:imageUrl,
      summary:document.getElementById('news-summary').value,content,
      title_eu:document.getElementById('news-title-eu').value?.trim()||'',
      summary_eu:document.getElementById('news-summary-eu').value?.trim()||'',
      content_eu:document.getElementById('news-content-eu').value?.trim()||'',
      timestamp:firebase.firestore.FieldValue.serverTimestamp()
    };
    const editId=document.getElementById('news-edit-id').value;
    
    if(editId)await db.collection('news').doc(editId).update(data);else await db.collection('news').add(data);
    toast(editId?'Noticia actualizada':'Noticia publicada','success');clearNewsForm();loadNewsList();loadDashboardStats();
  } catch(e) {
    toast('Error: '+e.message,'error');
  } finally {
    btn.innerHTML='<i data-feather="send"></i> Publicar';btn.disabled=false;feather.replace();
  }
}
async function editNews(id){
  const doc=await db.collection('news').doc(id).get();if(!doc.exists)return;
  const n=doc.data();
  document.getElementById('news-edit-id').value=id;document.getElementById('news-title').value=n.title||'';document.getElementById('news-date').value=n.date||'';document.getElementById('news-tag').value=n.tag||'';document.getElementById('news-image').value=n.image||'';document.getElementById('news-summary').value=n.summary||'';document.getElementById('news-content').value=n.content||'';
  document.getElementById('news-title-eu').value=n.title_eu||'';document.getElementById('news-summary-eu').value=n.summary_eu||'';document.getElementById('news-content-eu').value=n.content_eu||'';
  document.getElementById('news-form-title').textContent='Editar noticia';document.getElementById('news-save-btn').innerHTML='<i data-feather="save"></i> Actualizar';
  feather.replace();updateNewsPreview();
}
async function deleteNews(id){
  if(!confirm('Eliminar esta noticia?'))return;
  const snap=await db.collection('news').doc(id).get();
  const photo=snap.exists?(snap.data().image||''):'';
  await db.collection('news').doc(id).delete();
  await deleteStorageFileByUrl(photo,'news');
  toast('Noticia eliminada','success');loadNewsList();loadDashboardStats();
}
// Oculta/muestra una noticia sin borrarla: las noticias ocultas no aparecen
// en el inicio, en la lista de noticias ni son accesibles por enlace directo.
async function toggleNewsVisibility(id, currentlyHidden){
  try{
    await db.collection('news').doc(id).update({hidden: !currentlyHidden});
    toast(currentlyHidden ? 'Noticia visible de nuevo' : 'Noticia ocultada de la web', 'success');
    loadNewsList();
  }catch(e){toast('Error: '+e.message,'error');}
}
function clearNewsForm(){
  ['news-edit-id','news-title','news-date','news-tag','news-image','news-summary','news-content','news-image-file','news-title-eu','news-summary-eu','news-content-eu'].forEach(id=>{const el=document.getElementById(id);if(el)el.value='';});
  const lbl=document.getElementById('news-image-filename');if(lbl)lbl.textContent='';
  document.getElementById('news-form-title').textContent='Nueva noticia';document.getElementById('news-save-btn').innerHTML='<i data-feather="send"></i> Publicar';
  feather.replace();updateNewsPreview();
}

// ── MENSAJES DE CONTACTO ──
async function loadMessages(){
  const container=document.getElementById('messages-list');
  container.innerHTML='<div style="text-align:center;padding:1.5rem;"><div class="spinner" style="margin:0 auto;"></div></div>';
  try{
    const snap=await db.collection('messages').orderBy('timestamp','desc').get();
    if(snap.empty){container.innerHTML='<div style="text-align:center;padding:2rem;color:rgba(255,255,255,0.3);font-size:.82rem;">No hay mensajes</div>';return;}

    container.innerHTML='';
    snap.docs.forEach(doc=>{
      const m=doc.data();
      const card=document.createElement('div');
      card.style.cssText="background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.07);border-radius:8px;padding:1rem;margin-bottom:.75rem;";

      const head=document.createElement('div');
      head.style.cssText="display:flex;justify-content:space-between;align-items:flex-start;gap:1rem;margin-bottom:.5rem;";

      const info=document.createElement('div');
      const nameDiv=document.createElement('div'); nameDiv.style.cssText="font-weight:700;color:white;"; nameDiv.textContent=m.name||'(sin nombre)';
      const emailDiv=document.createElement('div'); emailDiv.style.cssText="font-size:.78rem;color:var(--accent-bright);"; emailDiv.textContent=m.email||'';
      const dateDiv=document.createElement('div'); dateDiv.style.cssText="font-size:.75rem;color:rgba(255,255,255,0.35);margin-top:.15rem;";
      dateDiv.textContent=m.timestamp?new Date(m.timestamp.seconds*1000).toLocaleString():'';
      info.appendChild(nameDiv); info.appendChild(emailDiv); info.appendChild(dateDiv);

      const actions=document.createElement('div'); actions.style.cssText="display:flex;gap:.4rem;flex-shrink:0;";
      const btnReply=document.createElement('a'); btnReply.className="btn btn-ghost btn-sm"; btnReply.title='Responder';
      btnReply.href='mailto:'+encodeURIComponent(m.email||'')+'?subject='+encodeURIComponent('Re: '+(m.subject||''));
      const iconReply=document.createElement('i'); iconReply.setAttribute('data-feather','corner-up-left'); btnReply.appendChild(iconReply);
      const btnDelete=document.createElement('button'); btnDelete.className="btn btn-danger btn-sm"; btnDelete.title='Eliminar'; btnDelete.onclick=()=>deleteMessage(doc.id);
      const iconDelete=document.createElement('i'); iconDelete.setAttribute('data-feather','trash-2'); btnDelete.appendChild(iconDelete);
      actions.appendChild(btnReply); actions.appendChild(btnDelete);

      head.appendChild(info); head.appendChild(actions);

      const subjectDiv=document.createElement('div'); subjectDiv.style.cssText="font-weight:600;color:rgba(255,255,255,0.85);margin-bottom:.35rem;font-size:.85rem;"; subjectDiv.textContent=m.subject||'';
      const bodyDiv=document.createElement('div'); bodyDiv.style.cssText="color:rgba(255,255,255,0.6);font-size:.82rem;white-space:pre-wrap;line-height:1.5;"; bodyDiv.textContent=m.message||'';

      card.appendChild(head); card.appendChild(subjectDiv); card.appendChild(bodyDiv);
      container.appendChild(card);
    });

    feather.replace();
  }catch(e){container.innerHTML=`<div style="color:#f87171;font-size:.8rem;padding:1rem;">Error: ${e.message}</div>`;}
}
async function deleteMessage(id){
  if(!confirm('¿Eliminar este mensaje?'))return;
  try{
    await db.collection('messages').doc(id).delete();
    toast('Mensaje eliminado','success');
    loadMessages();loadDashboardStats();
  }catch(e){toast('Error: '+e.message,'error');}
}

// ── COMPETICIONES ──
let currentDBData=null, compMode='journey';

function setCompMode(mode){
  compMode=mode;
  const jBtn=document.getElementById('mode-journey'),sBtn=document.getElementById('mode-standings'),cBtn=document.getElementById('mode-calendar'),jGrp=document.getElementById('journey-num-group');
  if(mode==='journey'){
    jBtn.className='btn btn-primary btn-sm';sBtn.className='btn btn-ghost btn-sm';cBtn.className='btn btn-ghost btn-sm';
    jGrp.style.display='block';
    document.getElementById('raw-input').placeholder='Pega los partidos de la jornada...';
  } else if(mode==='standings') {
    sBtn.className='btn btn-primary btn-sm';jBtn.className='btn btn-ghost btn-sm';cBtn.className='btn btn-ghost btn-sm';
    jGrp.style.display='none';
    document.getElementById('raw-input').placeholder='Pega la tabla de clasificación (Pos Equipo PJ PG PE PP GF GC Pts)...';
  } else {
    cBtn.className='btn btn-primary btn-sm';jBtn.className='btn btn-ghost btn-sm';sBtn.className='btn btn-ghost btn-sm';
    jGrp.style.display='none';
    document.getElementById('raw-input').placeholder='Pega el calendario completo de todas las jornadas...';
  }
}

async function loadCompetitionData(){
  const catId=document.getElementById('comp-category').value;
  try{
    const doc=await db.collection('competitions').doc(catId).get();
    currentDBData=doc.exists?doc.data():{name:catId,competition:'Pendiente',season:'2025/26',results:[],standings:[],teams:[]};
    if(!currentDBData.teams)currentDBData.teams=[];
    
    document.getElementById('comp-competition-name').value = currentDBData.competition || '';
    document.getElementById('comp-season-name').value = currentDBData.season || '';
    
    renderResultsTable(currentDBData.results||[]);
    renderMasterTeams(currentDBData.teams||[]);
  }catch(e){toast('Error cargando datos: '+e.message,'error');}
}

// ── LISTA MAESTRA DE EQUIPOS ──
function renderMasterTeams(teams){
  const el=document.getElementById('master-teams-list');
  if(!teams.length){
    el.innerHTML='<span style="color:rgba(255,255,255,0.25);font-size:.8rem;">Sin equipos registrados. Añade los nombres oficiales de los equipos de la competición.</span>';
    return;
  }
  el.innerHTML=teams.map((t,i)=>`
    <div style="display:inline-flex;align-items:center;gap:.4rem;background:rgba(18,85,201,0.12);border:1px solid rgba(18,85,201,0.25);border-radius:20px;padding:.25rem .75rem .25rem .65rem;font-size:.8rem;color:rgba(255,255,255,0.85);">
      ${t}
      <button onclick="renameMasterTeam('${t.replace(/'/g,"\\'")}')" style="background:none;border:none;color:rgba(255,255,255,0.35);cursor:pointer;padding:0;display:flex;align-items:center;" title="Renombrar (p.ej. cambio de patrocinador)"><i data-feather="edit-2" style="width:12px;height:12px;"></i></button>
      <button onclick="removeMasterTeam(${i})" style="background:none;border:none;color:rgba(255,255,255,0.35);cursor:pointer;padding:0;display:flex;align-items:center;" title="Eliminar"><i data-feather="x" style="width:12px;height:12px;"></i></button>
    </div>
  `).join('');
  feather.replace();
}

function openAddTeamModal(){document.getElementById('new-master-team').value='';document.getElementById('add-team-modal').style.display='flex';setTimeout(()=>document.getElementById('new-master-team').focus(),100);}

async function addMasterTeam(){
  const name=document.getElementById('new-master-team').value.trim();
  if(!name){toast('Introduce un nombre','error');return;}
  if(!currentDBData){toast('Carga primero la categoría','error');return;}
  const teams=[...(currentDBData.teams||[])];
  if(teams.includes(name)){toast('Ese equipo ya existe en la lista','error');return;}
  teams.push(name);
  const catId=document.getElementById('comp-category').value;
  try{
    await db.collection('competitions').doc(catId).update({teams});
    currentDBData.teams=teams;
    renderMasterTeams(teams);
    document.getElementById('add-team-modal').style.display='none';
    toast(`"${name}" añadido a la lista maestra`,'success');
  }catch(e){toast('Error: '+e.message,'error');}
}

// Renombra un equipo en todo: lista maestra, partidos ya guardados, clasificación
// (se recalcula) y el escudo en competitions/teamLogos. Útil cuando un equipo
// cambia de patrocinador/nombre y se sube así en la siguiente jornada, en vez
// de crear un equipo nuevo sin historial.
async function renameMasterTeam(oldName){
  if(!currentDBData)return;
  const input=prompt(`Nuevo nombre para "${oldName}":\n\n(Usa esto cuando un equipo cambie de nombre por patrocinador, no crees uno nuevo.)`, oldName);
  if(input===null)return;
  const newName=input.trim();
  if(!newName||newName===oldName)return;

  const catId=document.getElementById('comp-category').value;
  const teams=[...(currentDBData.teams||[])];
  const mergingIntoExisting=teams.includes(newName);
  const newTeams=teams.filter(t=>t!==oldName);
  if(!mergingIntoExisting)newTeams.push(newName);

  const newResults=(currentDBData.results||[]).map(m=>({
    ...m,
    home: m.home===oldName ? newName : m.home,
    away: m.away===oldName ? newName : m.away
  }));

  const newStandings=AdminLogic.calculateStandings(newResults, newTeams);

  try{
    await db.collection('competitions').doc(catId).set(
      AdminLogic.generateCategoryData(currentDBData.name,currentDBData.competition,currentDBData.season,newResults,newStandings,newTeams)
    );

    // Trasladar el escudo guardado bajo el nombre antiguo, si lo hay
    try{
      const logoDoc=await db.collection('competitions').doc('teamLogos').get();
      if(logoDoc.exists){
        const logos=logoDoc.data();
        if(logos[oldName]!==undefined){
          const update={};
          update[oldName]=firebase.firestore.FieldValue.delete();
          if(logos[newName]===undefined)update[newName]=logos[oldName];
          await db.collection('competitions').doc('teamLogos').update(update);
        }
      }
    }catch(e){console.warn('[renameMasterTeam] No se pudo actualizar el escudo:',e.message);}

    currentDBData.teams=newTeams;
    currentDBData.results=newResults;
    currentDBData.standings=newStandings;
    renderMasterTeams(newTeams);
    renderResultsTable(newResults);
    toast(mergingIntoExisting
      ? `"${oldName}" fusionado con "${newName}" (partidos, clasificación y escudo actualizados)`
      : `"${oldName}" renombrado a "${newName}" en todo`,'success');
  }catch(e){toast('Error: '+e.message,'error');}
}

async function removeMasterTeam(idx){
  if(!currentDBData)return;
  const name=currentDBData.teams[idx];
  if(!confirm(`¿Eliminar "${name}" de la lista maestra?\n\nEsto no borra sus resultados, solo el nombre oficial de la lista.`))return;
  const teams=[...(currentDBData.teams||[])].filter((_,i)=>i!==idx);
  const catId=document.getElementById('comp-category').value;
  try{
    await db.collection('competitions').doc(catId).update({teams});
    currentDBData.teams=teams;
    renderMasterTeams(teams);
    toast(`"${name}" eliminado de la lista`,'success');
  }catch(e){toast('Error: '+e.message,'error');}
}

// ── DETECCIÓN DE DUPLICADOS ──
// Compara con normalizeTeamName (solo mayúsculas+espacios) para detectar parecidos.
// El nombre que se GUARDA es siempre el nombre oficial de la lista maestra.
const SIM_THRESHOLD = 0.75;

function findSimilarMaster(rawName, masterTeams){
  // Comparamos versiones normalizadas, pero devolvemos el nombre oficial original
  const normRaw = AdminLogic.normalizeTeamName(rawName);
  let best=null, bestSim=0;
  for(const t of masterTeams){
    const normMaster = AdminLogic.normalizeTeamName(t);
    const sim = similarity(normRaw, normMaster);
    if(sim>bestSim){bestSim=sim;best=t;}
  }
  // Solo avisar si no es coincidencia exacta (normalizada) con algún maestro
  const exactNormMatch = masterTeams.some(t => AdminLogic.normalizeTeamName(t) === normRaw);
  return (!exactNormMatch && bestSim>=SIM_THRESHOLD && best) ? {match:best, sim:bestSim} : null;
}

// Coincidencia EXACTA tras normalizar (mismos caracteres salvo puntos/mayúsculas/espacios),
// p.ej. "BM Loyola" vs "BM. LOYOLA". Esto se corrige SIEMPRE en silencio al nombre oficial,
// sin preguntar, porque no hay ambigüedad posible.
function findExactMaster(rawName, masterTeams){
  const normRaw = AdminLogic.normalizeTeamName(rawName);
  return masterTeams.find(t => AdminLogic.normalizeTeamName(t) === normRaw) || null;
}

let _dupPendingMatches=null, _dupPendingAllResults=null, _dupPendingStandings=null, _dupPendingStandingsRows=null, _dupMode='journey';

function checkDuplicatesAndProceed(matches, allResults, standings){
  _dupMode='journey';
  const masterTeams=currentDBData.teams||[];
  if(!masterTeams.length){
    _finalizeSave(matches, allResults, standings, []);
    return;
  }

  // 1) Autocorrección silenciosa de coincidencias exactas (solo difieren en puntos/mayúsculas)
  const autoMap={};
  for(const name of [...new Set(matches.flatMap(m=>[m.home,m.away]))]){
    if(masterTeams.includes(name))continue;
    const exact=findExactMaster(name, masterTeams);
    if(exact)autoMap[name]=exact;
  }
  const hasAuto=Object.keys(autoMap).length>0;
  const applyAuto=n=>autoMap[n]||n;
  const fixedMatches=hasAuto?matches.map(m=>({...m,home:applyAuto(m.home),away:applyAuto(m.away)})):matches;
  const fixedAllResults=hasAuto?allResults.map(m=>({...m,home:applyAuto(m.home),away:applyAuto(m.away)})):allResults;
  const fixedStandings=hasAuto?AdminLogic.calculateStandings(fixedAllResults,currentDBData.teams):standings;

  // 2) Detección de variantes NO exactas (requieren confirmación del admin)
  const allNames=[...new Set(fixedMatches.flatMap(m=>[m.home,m.away]))];
  const suspectRows=[];
  for(const name of allNames){
    // Coincidencia exacta de string → no avisar
    if(masterTeams.includes(name))continue;
    const found=findSimilarMaster(name, masterTeams);
    if(found)suspectRows.push({detected:name, suggested:found.match, sim:found.sim});
  }

  if(!suspectRows.length){
    if(hasAuto)toast(`Nombres corregidos automáticamente: ${Object.entries(autoMap).map(([o,n])=>`"${o}"→"${n}"`).join(', ')}`,'success');
    _finalizeSave(fixedMatches, fixedAllResults, fixedStandings, []);
    return;
  }

  _dupPendingMatches=fixedMatches;
  _dupPendingAllResults=fixedAllResults;
  _dupPendingStandings=fixedStandings;
  showDupModal(suspectRows, masterTeams);
}

function showDupModal(rows, masterTeams){
  const container=document.getElementById('dup-rows');
  container.innerHTML=rows.map((r,i)=>{
    const opts=masterTeams.map(t=>`<option value="${t}" ${t===r.suggested?'selected':''}>${t}</option>`).join('');
    return`<div class="team-map-row" data-detected="${r.detected}">
      <span class="team-map-detected" title="${Math.round(r.sim*100)}% similar">⚠️ ${r.detected}</span>
      <span class="team-map-arrow">→ usar:</span>
      <select class="team-map-select" data-idx="${i}">${opts}<option value="__keep__">[Conservar tal cual]</option></select>
    </div>`;
  }).join('');
  feather.replace();
  document.getElementById('dup-modal').style.display='flex';
}

function closeDupModal(){
  document.getElementById('dup-modal').style.display='none';
  _dupPendingMatches=null;_dupPendingAllResults=null;_dupPendingStandings=null;_dupPendingStandingsRows=null;
  toast('Importación cancelada','info');
}

// Si tras el mapeo dos filas de clasificación quedan con el mismo equipo
// (mismo problema que se está arreglando: filas duplicadas por variantes de nombre),
// nos quedamos con la más completa (más partidos jugados) y descartamos la otra.
function mergeDuplicateStandingsRows(rows){
  const byTeam=new Map();
  for(const r of rows){
    const existing=byTeam.get(r.team);
    if(!existing||(r.pj||0)>(existing.pj||0))byTeam.set(r.team,r);
  }
  return Array.from(byTeam.values()).sort((a,b)=>a.pos-b.pos).map((r,i)=>({...r,pos:i+1}));
}

function applyDupMappings(){
  const selects=document.querySelectorAll('.team-map-select');
  const mapping={};
  selects.forEach(sel=>{
    const detected=sel.closest('[data-detected]').dataset.detected;
    const chosen=sel.value;
    // __keep__ = conservar el nombre original tal cual (sin reemplazar)
    if(chosen!=='__keep__')mapping[detected]=chosen;
  });
  function applyMap(name){return mapping[name]||name;}
  document.getElementById('dup-modal').style.display='none';
  const applied=Object.keys(mapping);

  if(_dupMode==='standings'){
    if(!_dupPendingStandingsRows)return;
    const fixedRows=mergeDuplicateStandingsRows(_dupPendingStandingsRows.map(r=>({...r,team:applyMap(r.team)})));
    _dupPendingStandingsRows=null;
    finalizeStandingsOnly(fixedRows, applied);
    return;
  }

  if(!_dupPendingMatches)return;
  const fixedMatches=_dupPendingMatches.map(m=>({...m,home:applyMap(m.home),away:applyMap(m.away)}));
  const fixedAllResults=_dupPendingAllResults.map(m=>({...m,home:applyMap(m.home),away:applyMap(m.away)}));
  const fixedStandings=AdminLogic.calculateStandings(fixedAllResults, currentDBData.teams);
  _dupPendingMatches=null;_dupPendingAllResults=null;_dupPendingStandings=null;
  _finalizeSave(fixedMatches, fixedAllResults, fixedStandings, applied);
}

function _finalizeSave(matches, allResults, standings, mappingsApplied){
  if(mappingsApplied.length) toast(`Nombres corregidos: ${mappingsApplied.join(', ')}`, 'success');
  displayPreview(matches, standings, allResults);
}

// ── TABLA RESULTADOS ──
function renderResultsTable(results){
  const tbody=document.getElementById('results-tbody');
  if(!results.length){
    tbody.innerHTML='<tr><td colspan="6" style="text-align:center;color:rgba(255,255,255,0.3);">Sin resultados</td></tr>';
    return;
  }
  const journeys=[...new Set(results.map(r=>r.journey))].sort((a,b)=>a-b);
  const filterSelect=document.getElementById('filter-journey');
  const currentVal=filterSelect.value;
  filterSelect.innerHTML='<option value="">Todas las jornadas</option>'+journeys.map(j=>`<option value="${j}" ${currentVal==j?'selected':''}>Jornada ${j}</option>`).join('');
  tbody.innerHTML=results.map((m,idx)=>
    `<tr>
      <td><span class="badge badge-blue">J${m.journey}</span></td>
      <td style="font-weight:600;color:white;">${m.home}</td>
      <td style="text-align:center;font-family:'Archivo',sans-serif;font-weight:900;font-size:1rem;color:var(--accent-bright);">${m.score}</td>
      <td style="font-weight:600;color:white;">${m.away}</td>
      <td style="color:rgba(255,255,255,0.4);font-size:.78rem;">${m.date||''} ${m.time||''}</td>
      <td style="text-align:center;">
        <button onclick="openEditMatchModal(${idx})" class="btn btn-ghost btn-sm" style="background:none;border:none;color:var(--accent-bright);margin-right:.25rem;" title="Editar"><i data-feather="edit-2" style="width:14px;height:14px;"></i></button>
        <button onclick="deleteMatch(${idx})" class="btn btn-danger btn-sm" title="Borrar este partido"><i data-feather="trash-2" style="width:14px;height:14px;"></i></button>
      </td>
    </tr>`
  ).join('');
  feather.replace();
}

function filterResults(){
  if(!currentDBData)return;
  const j=document.getElementById('filter-journey').value;
  const results=j?(currentDBData.results||[]).filter(r=>r.journey==j):(currentDBData.results||[]);
  const tbody=document.getElementById('results-tbody');
  if(!results.length){
    tbody.innerHTML='<tr><td colspan="6" style="text-align:center;color:rgba(255,255,255,0.3);">Sin resultados para esta jornada</td></tr>';
    return;
  }
  const allResults=currentDBData.results||[];
  
    tbody.innerHTML = '';
    results.forEach(m => {
      const tr = document.createElement('tr');
      const tdDate = document.createElement('td'); tdDate.style.cssText = "font-size:.8rem;color:rgba(255,255,255,0.4);"; tdDate.textContent = m.date || 'S/D';
      const tdTime = document.createElement('td'); tdTime.style.cssText = "font-family:'Archivo',sans-serif;font-weight:700;color:var(--accent-bright);"; tdTime.textContent = m.time || '-';
      const tdLocal = document.createElement('td'); tdLocal.style.cssText = "font-weight:600;color:white;text-align:right;"; tdLocal.textContent = m.local;
      const tdRes = document.createElement('td'); tdRes.style.cssText = "text-align:center;font-weight:900;background:rgba(255,255,255,0.05);border-radius:4px;"; tdRes.textContent = m.result || 'vs';
      const tdVisit = document.createElement('td'); tdVisit.style.cssText = "font-weight:600;color:white;"; tdVisit.textContent = m.visitor;
      
      const tdActions = document.createElement('td');
      const actionDiv = document.createElement('div'); actionDiv.style.cssText = "display:flex;gap:.4rem;";
      const btnEdit = document.createElement('button'); btnEdit.className = "btn btn-ghost btn-sm"; btnEdit.onclick = () => editResult(m.id);
      const iconEdit = document.createElement('i'); iconEdit.setAttribute('data-feather', 'edit-2'); btnEdit.appendChild(iconEdit);
      const btnDelete = document.createElement('button'); btnDelete.className = "btn btn-danger btn-sm"; btnDelete.onclick = () => deleteResult(m.id);
      const iconDelete = document.createElement('i'); iconDelete.setAttribute('data-feather', 'trash-2'); btnDelete.appendChild(iconDelete);
      
      actionDiv.appendChild(btnEdit); actionDiv.appendChild(btnDelete);
      tdActions.appendChild(actionDiv);
      
      tr.appendChild(tdDate); tr.appendChild(tdTime); tr.appendChild(tdLocal); tr.appendChild(tdRes); tr.appendChild(tdVisit); tr.appendChild(tdActions);
      tbody.appendChild(tr);
    });

  feather.replace();
}

// ── BORRAR PARTIDO INDIVIDUAL ──
async function deleteMatch(idx){
  if(!currentDBData)return;
  const allResults=currentDBData.results||[];
  const m=allResults[idx];
  if(!m){toast('Partido no encontrado','error');return;}
  if(!confirm(`¿Borrar el partido:\n${m.home} ${m.score} ${m.away} (J${m.journey})?\n\nSe recalculará la clasificación automáticamente.`))return;
  const newResults=allResults.filter((_,i)=>i!==idx);
  const newStandings=AdminLogic.calculateStandings(newResults, currentDBData.teams);
  const catId=document.getElementById('comp-category').value;
  try{
    await db.collection('competitions').doc(catId).set(
      AdminLogic.generateCategoryData(currentDBData.name,currentDBData.competition,currentDBData.season,newResults,newStandings,currentDBData.teams)
    );
    currentDBData.results=newResults;
    currentDBData.standings=newStandings;
    toast('Partido borrado. Clasificación recalculada.','success');
    renderResultsTable(newResults);
    const j=document.getElementById('filter-journey').value;
    if(j)filterResults();
  }catch(e){toast('Error: '+e.message,'error');}
}

// ── BORRAR JORNADA COMPLETA ──
async function deleteFilteredJourney(){
  const j=document.getElementById('filter-journey').value;
  if(!j){toast('Selecciona una jornada en el filtro primero','error');return;}
  if(!currentDBData)return;
  if(!confirm(`¿Borrar COMPLETAMENTE la Jornada ${j} y todos sus partidos?\n\nSe recalculará la clasificación.`))return;
  const newResults=(currentDBData.results||[]).filter(m=>String(m.journey)!==String(j));
  const newStandings=AdminLogic.calculateStandings(newResults, currentDBData.teams);
  const catId=document.getElementById('comp-category').value;
  try{
    await db.collection('competitions').doc(catId).set(
      AdminLogic.generateCategoryData(currentDBData.name,currentDBData.competition,currentDBData.season,newResults,newStandings,currentDBData.teams)
    );
    currentDBData.results=newResults;
    currentDBData.standings=newStandings;
    toast(`Jornada ${j} eliminada. Clasificación recalculada.`,'success');
    document.getElementById('filter-journey').value='';
    renderResultsTable(newResults);
  }catch(e){toast('Error: '+e.message,'error');}
}

// ── PROCESAR INPUT ──
function processInput(){
  const text=document.getElementById('raw-input').value;
  const journeyNum=parseInt(document.getElementById('journey-number').value);
  if(!text.trim())return;
  if(!currentDBData){toast('Carga primero los datos de la categoría','error');return;}
  if(compMode==='journey'){
    const newMatches=AdminLogic.parseJourneyText(text,journeyNum,{season:currentDBData&&currentDBData.season});
    if(!newMatches.length){toast('No se detectaron partidos','error');return;}
    const hist=(currentDBData.results||[]).filter(m=>Number(m.journey||1)!==journeyNum);
    const allResults=AdminLogic.mergeResults(hist,newMatches);
    const newStandings=AdminLogic.calculateStandings(allResults, currentDBData.teams);
    checkDuplicatesAndProceed(newMatches, allResults, newStandings);
  }else if(compMode==='standings'){
    const newStandings=AdminLogic.parseStandingsTable(text);
    if(!newStandings.length){toast('No se pudo procesar la tabla','error');return;}
    processStandingsInput(newStandings);
  }else{
    const data=AdminLogic.parseCalendarText(text);
    if(!data.matches.length){toast('No se pudo procesar el calendario completo','error');return;}
    displayCalendarPreview(data.matches, data.teams);
  }
}

function displayPreview(matches, standings, allResults){
  document.getElementById('preview-area').style.display='block';
  document.getElementById('match-count').textContent=`${matches.length} partidos`;
  document.getElementById('parsed-results').innerHTML=matches.map(m=>`
    <div style="background:rgba(255,255,255,0.04);padding:.65rem .875rem;border-radius:8px;border:1px solid rgba(255,255,255,0.06);margin-bottom:.5rem;display:flex;justify-content:space-between;align-items:center;font-size:.82rem;">
      <span style="color:rgba(255,255,255,0.5);">J${m.journey}</span>
      <span style="font-weight:600;color:white;">${m.home}</span>
      <span style="font-family:'Archivo',sans-serif;font-weight:900;color:var(--accent-bright);padding:.2rem .6rem;background:rgba(18,85,201,0.2);border-radius:4px;">${m.score}</span>
      <span style="font-weight:600;color:white;">${m.away}</span>
    </div>`).join('');
  const tolosa=standings.find(t=>t.team?.toLowerCase().includes('tolosa'));
  document.getElementById('standings-summary').textContent=tolosa?`Tolosa CF queda en #${tolosa.pos} con ${tolosa.pts} puntos.`:`${standings.length} equipos en la clasificación.`;
  window.finalData=AdminLogic.generateCategoryData(currentDBData.name||'Categoría',currentDBData.competition||'Competición',currentDBData.season||'2025/26',allResults,standings,currentDBData.teams);
}

// Igual que checkDuplicatesAndProceed pero para una clasificación pegada entera:
// corrige en silencio las variantes exactas (puntos/mayúsculas) contra la lista
// maestra, funde filas que queden duplicadas y solo pregunta ante variantes ambiguas.
function processStandingsInput(rows){
  _dupMode='standings';
  const masterTeams=currentDBData.teams||[];
  if(!masterTeams.length){finalizeStandingsOnly(rows, []);return;}

  const autoMap={};
  for(const row of rows){
    if(masterTeams.includes(row.team))continue;
    const exact=findExactMaster(row.team, masterTeams);
    if(exact)autoMap[row.team]=exact;
  }
  const hasAuto=Object.keys(autoMap).length>0;
  let fixedRows=hasAuto?mergeDuplicateStandingsRows(rows.map(r=>({...r,team:autoMap[r.team]||r.team}))):rows;

  const allNames=[...new Set(fixedRows.map(r=>r.team))];
  const suspectRows=[];
  for(const name of allNames){
    if(masterTeams.includes(name))continue;
    const found=findSimilarMaster(name, masterTeams);
    if(found)suspectRows.push({detected:name, suggested:found.match, sim:found.sim});
  }

  if(!suspectRows.length){
    if(hasAuto)toast(`Nombres corregidos automáticamente: ${Object.entries(autoMap).map(([o,n])=>`"${o}"→"${n}"`).join(', ')}`,'success');
    finalizeStandingsOnly(fixedRows, []);
    return;
  }

  _dupPendingStandingsRows=fixedRows;
  showDupModal(suspectRows, masterTeams);
}

function finalizeStandingsOnly(standings, mappingsApplied){
  if(mappingsApplied.length)toast(`Nombres corregidos: ${mappingsApplied.join(', ')}`,'success');
  displayPreviewStandingsOnly(standings);
}

function displayPreviewStandingsOnly(standings){
  document.getElementById('preview-area').style.display='block';
  document.getElementById('match-count').textContent=`${standings.length} equipos`;
  document.getElementById('parsed-results').innerHTML=`<table class="data-table"><thead><tr><th>Pos</th><th>Equipo</th><th>PJ</th><th>Pts</th></tr></thead><tbody>${standings.map(t=>`<tr><td style="color:var(--accent-bright);font-weight:700;">${t.pos}</td><td>${t.team}</td><td>${t.pj}</td><td style="font-weight:700;">${t.pts}</td></tr>`).join('')}</tbody></table>`;
  const tolosa=standings.find(t=>t.team?.toLowerCase().includes('tolosa'));
  document.getElementById('standings-summary').textContent=tolosa?`Tolosa CF en #${tolosa.pos} con ${tolosa.pts} puntos.`:'Clasificación importada manualmente.';
  window.finalData=AdminLogic.generateCategoryData(currentDBData.name,currentDBData.competition,currentDBData.season,currentDBData.results||[],standings,currentDBData.teams);
}

async function saveToCloud(){
  if(!window.finalData)return;
  const btn=document.getElementById('save-btn'),catId=document.getElementById('comp-category').value;
  btn.innerHTML='<div class="spinner"></div>';btn.disabled=true;
  try{
    await db.collection('competitions').doc(catId).set(window.finalData);
    toast('¡Guardado en Firebase!','success');
    document.getElementById('preview-area').style.display='none';
    document.getElementById('raw-input').value='';
    await loadCompetitionData();
  }catch(e){toast('Error al guardar: '+e.message,'error');}
  finally{btn.innerHTML='<i data-feather="cloud"></i> Guardar en Firebase';btn.disabled=false;feather.replace();}
}

async function repairDatabase(){
  if(!confirm('Ejecutar limpieza de duplicados?'))return;
  try{
    const catId=document.getElementById('comp-category').value;
    const doc=await db.collection('competitions').doc(catId).get();
    if(!doc.exists){toast('Sin datos que reparar','info');return;}
    const data=doc.data(),oldResults=data.results||[];
    const resultsMap=new Map();
    oldResults.forEach(m=>resultsMap.set(AdminLogic.getMatchKey(m),m));
    const cleaned=Array.from(resultsMap.values()).sort((a,b)=>a.journey-b.journey);
    const newStandings=AdminLogic.calculateStandings(cleaned, data.teams);
    await db.collection('competitions').doc(catId).set(AdminLogic.generateCategoryData(data.name,data.competition,data.season,cleaned,newStandings,data.teams||[]));
    toast(`Limpieza: ${oldResults.length} → ${cleaned.length} partidos`,'success');loadCompetitionData();
  }catch(e){toast('Error: '+e.message,'error');}
}

// ── CLASIFICACIÓN ──
async function loadStandings(){
  const catId=document.getElementById('standings-category').value;
  const tbody=document.getElementById('standings-tbody');
  tbody.innerHTML='<tr><td colspan="11" style="text-align:center;"><div class="spinner" style="margin:0 auto;"></div></td></tr>';
  try{
    const doc=await db.collection('competitions').doc(catId).get();
    if(!doc.exists||!doc.data().standings?.length){
      tbody.innerHTML='<tr><td colspan="11" style="text-align:center;color:rgba(255,255,255,0.3);">Sin clasificación para esta categoría</td></tr>';return;
    }
    const standings=doc.data().standings;
    
    tbody.innerHTML = '';
    standings.forEach((t, i) => {
      const tr = document.createElement('tr');
      const tdPos = document.createElement('td'); tdPos.style.cssText = "font-family:'Archivo',sans-serif;font-weight:900;color:var(--accent-bright);font-size:1.1rem;"; tdPos.textContent = t.pos;
      const tdTeam = document.createElement('td'); tdTeam.style.cssText = "font-weight:600;color:white;"; tdTeam.textContent = t.team;
      const tdPJ = document.createElement('td'); tdPJ.style.cssText = "color:rgba(255,255,255,0.5);"; tdPJ.textContent = t.pj;
      const tdPG = document.createElement('td'); tdPG.textContent = t.pg;
      const tdPE = document.createElement('td'); tdPE.textContent = t.pe;
      const tdPP = document.createElement('td'); tdPP.textContent = t.pp;
      const tdGF = document.createElement('td'); tdGF.style.cssText = "color:rgba(255,255,255,0.4);font-size:.8rem;"; tdGF.textContent = t.gf;
      const tdGC = document.createElement('td'); tdGC.style.cssText = "color:rgba(255,255,255,0.4);font-size:.8rem;"; tdGC.textContent = t.gc;
      const tdDif = document.createElement('td'); tdDif.style.cssText = "color:rgba(255,255,255,0.5);font-size:.85rem;"; tdDif.textContent = t.dif;
      const tdPts = document.createElement('td'); tdPts.style.cssText = "font-weight:700;color:var(--accent-bright);"; tdPts.textContent = t.pts;
      
      const tdActions = document.createElement('td');
      const btnDelete = document.createElement('button'); btnDelete.className = "btn btn-danger btn-sm"; btnDelete.onclick = () => deleteStanding(t.id);
      const iconDelete = document.createElement('i'); iconDelete.setAttribute('data-feather', 'trash-2'); btnDelete.appendChild(iconDelete);
      tdActions.appendChild(btnDelete);
      
      tr.appendChild(tdPos); tr.appendChild(tdTeam); tr.appendChild(tdPJ); tr.appendChild(tdPG); tr.appendChild(tdPE);
      tr.appendChild(tdPP); tr.appendChild(tdGF); tr.appendChild(tdGC); tr.appendChild(tdDif); tr.appendChild(tdPts); tr.appendChild(tdActions);
      tbody.appendChild(tr);
    });

    feather.replace();
  }catch(e){tbody.innerHTML=`<tr><td colspan="11" style="color:#f87171;padding:1rem;">Error: ${e.message}</td></tr>`;}
}

// ── BORRAR FILA DE CLASIFICACIÓN ──
async function deleteStandingRow(catId, teamName){
  if(!confirm(`¿Borrar a "${teamName}" de la clasificación?\n\nSolo borra esta fila de standings. Sus partidos en results NO se borran.`))return;
  try{
    const doc=await db.collection('competitions').doc(catId).get();
    if(!doc.exists)return;
    const data=doc.data();
    const newStandings=(data.standings||[]).filter(t=>t.team!==teamName);
    newStandings.forEach((t,i)=>t.pos=i+1);
    await db.collection('competitions').doc(catId).update({standings:newStandings});
    toast(`"${teamName}" eliminado de la clasificación`,'success');
    loadStandings();
  }catch(e){toast('Error: '+e.message,'error');}
}

// ── EQUIPOS (colección teams) ──
async function saveTeam(){
  const name=document.getElementById('team-name').value?.trim();
  if(!name){toast('El nombre es obligatorio','error');return;}
  const data={name,category:document.getElementById('team-category').value,season:document.getElementById('team-season').value,coach:document.getElementById('team-coach').value,competition:document.getElementById('team-competition').value};
  const editId=document.getElementById('team-edit-id').value;
  try{if(editId)await db.collection('teams').doc(editId).update(data);else await db.collection('teams').add(data);toast(editId?'Equipo actualizado':'Equipo guardado','success');clearTeamForm();loadTeams();}catch(e){toast('Error: '+e.message,'error');}
}
async function loadTeams(){
  const tbody=document.getElementById('teams-tbody');
  tbody.innerHTML='<tr><td colspan="5" style="text-align:center;"><div class="spinner" style="margin:0 auto;"></div></td></tr>';
  try{
    const snap=await db.collection('teams').get();
    if(snap.empty){tbody.innerHTML='<tr><td colspan="5" style="text-align:center;color:rgba(255,255,255,0.3);">Sin equipos registrados</td></tr>';return;}
    
    tbody.innerHTML = '';
    snap.docs.forEach(doc => {
      const t = doc.data();
      const tr = document.createElement('tr');
      const tdName = document.createElement('td'); tdName.style.cssText = "font-weight:600;color:white;"; tdName.textContent = t.name;
      const tdCat = document.createElement('td'); const spanCat = document.createElement('span'); spanCat.className = "badge badge-blue"; spanCat.textContent = t.category || '-'; tdCat.appendChild(spanCat);
      const tdCoach = document.createElement('td'); tdCoach.style.cssText = "color:rgba(255,255,255,0.6);"; tdCoach.textContent = t.coach || '-';
      const tdSeason = document.createElement('td'); tdSeason.style.cssText = "color:rgba(255,255,255,0.4);"; tdSeason.textContent = t.season || '-';
      const tdActions = document.createElement('td');
      const actionDiv = document.createElement('div'); actionDiv.style.cssText = "display:flex;gap:.4rem;";
      
      const btnEdit = document.createElement('button'); btnEdit.className = "btn btn-ghost btn-sm"; btnEdit.onclick = () => editTeam(doc.id);
      const iconEdit = document.createElement('i'); iconEdit.setAttribute('data-feather', 'edit-2'); btnEdit.appendChild(iconEdit);
      
      const btnDelete = document.createElement('button'); btnDelete.className = "btn btn-danger btn-sm"; btnDelete.onclick = () => deleteTeam(doc.id);
      const iconDelete = document.createElement('i'); iconDelete.setAttribute('data-feather', 'trash-2'); btnDelete.appendChild(iconDelete);
      
      actionDiv.appendChild(btnEdit); actionDiv.appendChild(btnDelete);
      tdActions.appendChild(actionDiv);
      
      tr.appendChild(tdName); tr.appendChild(tdCat); tr.appendChild(tdCoach); tr.appendChild(tdSeason); tr.appendChild(tdActions);
      tbody.appendChild(tr);
    });

    feather.replace();
  }catch(e){tbody.innerHTML=`<tr><td colspan="5" style="color:#f87171;padding:1rem;">Error: ${e.message}</td></tr>`;}
}
async function editTeam(id){
  const doc=await db.collection('teams').doc(id).get();if(!doc.exists)return;const t=doc.data();
  document.getElementById('team-edit-id').value=id;document.getElementById('team-name').value=t.name||'';document.getElementById('team-category').value=t.category||'senior';document.getElementById('team-season').value=t.season||'';document.getElementById('team-coach').value=t.coach||'';document.getElementById('team-competition').value=t.competition||'';
  document.getElementById('team-form-title').textContent='Editar equipo';
}
async function deleteTeam(id){if(!confirm('Eliminar este equipo?'))return;await db.collection('teams').doc(id).delete();toast('Equipo eliminado','success');loadTeams();}
function clearTeamForm(){['team-edit-id','team-name','team-season','team-coach','team-competition'].forEach(id=>document.getElementById(id).value='');document.getElementById('team-category').value='senior';document.getElementById('team-form-title').textContent='Nuevo equipo';}

// ── JUGADORES ──
async function savePlayer(){
  const name=document.getElementById('player-name').value?.trim();
  if(!name){toast('El nombre es obligatorio','error');return;}
  try {
    let photoUrl = document.getElementById('player-photo').value;
    const uploadedUrl = await uploadImageToStorage('player-photo-file', 'player-upload-progress', 'players');
    if (uploadedUrl) photoUrl = uploadedUrl;
    
    const data={name,number:parseInt(document.getElementById('player-number').value)||0,position:document.getElementById('player-position').value,team:document.getElementById('player-team').value,photo:photoUrl,notes:document.getElementById('player-notes').value};
    const editId=document.getElementById('player-edit-id').value;
    if(editId) await db.collection('players').doc(editId).update(data);
    else await db.collection('players').add(data);
    toast(editId?'Jugador actualizado':'Jugador guardado','success');
    clearPlayerForm();loadPlayers();loadDashboardStats();
  } catch(e) {
    toast('Error: '+e.message,'error');
  }
}
async function loadPlayers(){
  const tbody=document.getElementById('players-tbody');
  tbody.innerHTML='<tr><td colspan="5" style="text-align:center;"><div class="spinner" style="margin:0 auto;"></div></td></tr>';
  const teamFilter=document.getElementById('player-filter-team').value;
  try{
    const snap=await db.collection('players').orderBy('number').get();
    const docs=teamFilter?snap.docs.filter(d=>d.data().team===teamFilter):snap.docs;
    if(!docs.length){tbody.innerHTML='<tr><td colspan="5" style="text-align:center;color:rgba(255,255,255,0.3);">Sin jugadores registrados</td></tr>';return;}
    
    tbody.innerHTML = '';
    docs.forEach(doc => {
      const p = doc.data();
      const tr = document.createElement('tr');
      const tdNum = document.createElement('td'); tdNum.style.cssText = "font-family:'Archivo',sans-serif;font-weight:900;color:var(--accent-bright);font-size:1rem;"; tdNum.textContent = p.number || '-';
      const tdName = document.createElement('td'); tdName.style.cssText = "font-weight:600;color:white;"; tdName.textContent = p.name;
      const tdPos = document.createElement('td'); const spanPos = document.createElement('span'); spanPos.className = "badge badge-gray"; spanPos.textContent = p.position || '-'; tdPos.appendChild(spanPos);
      const tdTeam = document.createElement('td'); tdTeam.style.cssText = "font-size:.78rem;color:rgba(255,255,255,0.4);"; tdTeam.textContent = p.team || '-';
      
      const tdActions = document.createElement('td');
      const actionDiv = document.createElement('div'); actionDiv.style.cssText = "display:flex;gap:.4rem;";
      const btnEdit = document.createElement('button'); btnEdit.className = "btn btn-ghost btn-sm"; btnEdit.onclick = () => editPlayer(doc.id);
      const iconEdit = document.createElement('i'); iconEdit.setAttribute('data-feather', 'edit-2'); btnEdit.appendChild(iconEdit);
      const btnDelete = document.createElement('button'); btnDelete.className = "btn btn-danger btn-sm"; btnDelete.onclick = () => deletePlayer(doc.id);
      const iconDelete = document.createElement('i'); iconDelete.setAttribute('data-feather', 'trash-2'); btnDelete.appendChild(iconDelete);
      
      actionDiv.appendChild(btnEdit); actionDiv.appendChild(btnDelete);
      tdActions.appendChild(actionDiv);
      
      tr.appendChild(tdNum); tr.appendChild(tdName); tr.appendChild(tdPos); tr.appendChild(tdTeam); tr.appendChild(tdActions);
      tbody.appendChild(tr);
    });

    feather.replace();
  }catch(e){tbody.innerHTML=`<tr><td colspan="5" style="color:#f87171;padding:1rem;">Comprueba las reglas de Firestore: ${e.message}</td></tr>`;}
}
async function editPlayer(id){
  const doc=await db.collection('players').doc(id).get();if(!doc.exists)return;const p=doc.data();
  document.getElementById('player-edit-id').value=id;document.getElementById('player-name').value=p.name||'';document.getElementById('player-number').value=p.number||'';document.getElementById('player-position').value=p.position||'Central';document.getElementById('player-team').value=p.team||'senior-masculino';document.getElementById('player-photo').value=p.photo||'';document.getElementById('player-notes').value=p.notes||'';
  document.getElementById('player-form-title').textContent='Editar jugador';
}
async function deletePlayer(id){if(!confirm('Eliminar este jugador?'))return;const snap=await db.collection('players').doc(id).get();const photo=snap.exists?(snap.data().photo||''):'';await db.collection('players').doc(id).delete();await deleteStorageFileByUrl(photo,'players');toast('Jugador eliminado','success');loadPlayers();loadDashboardStats();}
function clearPlayerForm(){['player-edit-id','player-name','player-number','player-photo','player-notes','player-photo-file'].forEach(id=>{const el=document.getElementById(id);if(el)el.value='';});const lbl=document.getElementById('player-photo-filename');if(lbl)lbl.textContent='';document.getElementById('player-form-title').textContent='Nuevo jugador';}

// ── CUERPO TÉCNICO ──
async function saveStaff(){
  const name=document.getElementById('staff-name').value?.trim();
  const role=document.getElementById('staff-role').value?.trim();
  if(!name||!role){toast('Nombre y cargo son obligatorios','error');return;}
  let photoUrl=document.getElementById('staff-photo').value?.trim()||'';
  try{
    const uploadedUrl=await uploadImageToStorage('staff-photo-file','staff-upload-progress','staff');
    if(uploadedUrl)photoUrl=uploadedUrl;
  }catch(e){toast('Error subiendo la foto: '+e.message,'error');return;}
  const data={name,role,photo:photoUrl,order:parseInt(document.getElementById('staff-order').value)||0,team:'senior-masculino'};
  const editId=document.getElementById('staff-edit-id').value;
  try{
    if(editId)await db.collection('staff').doc(editId).update(data);
    else await db.collection('staff').add(data);
    toast(editId?'Miembro actualizado':'Miembro guardado','success');
    clearStaffForm();loadStaffAdmin();
  }catch(e){toast('Error: '+e.message,'error');}
}
async function loadStaffAdmin(){
  const tbody=document.getElementById('staff-tbody');
  if(!tbody)return;
  tbody.innerHTML='<tr><td colspan="4" style="text-align:center;"><div class="spinner" style="margin:0 auto;"></div></td></tr>';
  try{
    const snap=await db.collection('staff').orderBy('order').get();
    if(snap.empty){tbody.innerHTML='<tr><td colspan="4" style="text-align:center;color:rgba(255,255,255,0.3);">Sin miembros registrados</td></tr>';return;}
    
    tbody.innerHTML = '';
    snap.docs.forEach(doc => {
      const m = doc.data();
      const tr = document.createElement('tr');
      const tdName = document.createElement('td'); tdName.style.cssText = "font-weight:600;color:white;"; tdName.textContent = m.name;
      const tdRole = document.createElement('td'); const spanRole = document.createElement('span'); spanRole.className = "badge badge-blue"; spanRole.textContent = m.role || '-'; tdRole.appendChild(spanRole);
      const tdOrder = document.createElement('td'); tdOrder.style.cssText = "color:rgba(255,255,255,0.4);"; tdOrder.textContent = m.order || 0;
      
      const tdActions = document.createElement('td');
      const actionDiv = document.createElement('div'); actionDiv.style.cssText = "display:flex;gap:.4rem;";
      const btnEdit = document.createElement('button'); btnEdit.className = "btn btn-ghost btn-sm"; btnEdit.onclick = () => editStaff(doc.id);
      const iconEdit = document.createElement('i'); iconEdit.setAttribute('data-feather', 'edit-2'); btnEdit.appendChild(iconEdit);
      const btnDelete = document.createElement('button'); btnDelete.className = "btn btn-danger btn-sm"; btnDelete.onclick = () => deleteStaff(doc.id);
      const iconDelete = document.createElement('i'); iconDelete.setAttribute('data-feather', 'trash-2'); btnDelete.appendChild(iconDelete);
      
      actionDiv.appendChild(btnEdit); actionDiv.appendChild(btnDelete);
      tdActions.appendChild(actionDiv);
      
      tr.appendChild(tdName); tr.appendChild(tdRole); tr.appendChild(tdOrder); tr.appendChild(tdActions);
      tbody.appendChild(tr);
    });

    feather.replace();
  }catch(e){tbody.innerHTML=`<tr><td colspan="4" style="color:#f87171;padding:1rem;">Error: ${e.message}</td></tr>`;}
}
async function editStaff(id){
  const doc=await db.collection('staff').doc(id).get();if(!doc.exists)return;const m=doc.data();
  document.getElementById('staff-edit-id').value=id;
  document.getElementById('staff-name').value=m.name||'';
  document.getElementById('staff-role').value=m.role||'';
  document.getElementById('staff-photo').value=m.photo||'';
  document.getElementById('staff-order').value=m.order||0;
  document.getElementById('staff-form-title').textContent='Editar miembro';
}
async function deleteStaff(id){if(!confirm('Eliminar este miembro del cuerpo técnico?'))return;const snap=await db.collection('staff').doc(id).get();const photo=snap.exists?(snap.data().photo||''):'';await db.collection('staff').doc(id).delete();await deleteStorageFileByUrl(photo,'staff');toast('Miembro eliminado','success');loadStaffAdmin();}
function clearStaffForm(){['staff-edit-id','staff-name','staff-role','staff-photo','staff-order','staff-photo-file'].forEach(id=>{const el=document.getElementById(id);if(el)el.value='';});const lbl=document.getElementById('staff-photo-filename');if(lbl)lbl.textContent='';document.getElementById('staff-form-title').textContent='Nuevo miembro';}


// ── PATROCINADORES ──
async function saveSponsor(){
  const name=document.getElementById('sponsor-name').value?.trim();
  if(!name){toast('El nombre es obligatorio','error');return;}
  try {
    let logoUrl = document.getElementById('sponsor-logo').value;
    const uploadedUrl = await uploadImageToStorage('sponsor-logo-file', 'sponsor-upload-progress', 'sponsors');
    if (uploadedUrl) logoUrl = uploadedUrl;
    
    let webUrl=(document.getElementById('sponsor-url').value||'').trim();
    if(webUrl && !/^[a-z][a-z0-9+.-]*:/i.test(webUrl)) webUrl='https://'+webUrl; // www.empresa.com -> https://www.empresa.com
    const data={name,logo:logoUrl,url:webUrl,category:document.getElementById('sponsor-category').value};
    const editId=document.getElementById('sponsor-edit-id').value;
    if(editId) await db.collection('sponsors').doc(editId).update(data);
    else {
      // Un patrocinador nuevo va al final; luego se puede arrastrar a su sitio.
      const count = window._sponsorList ? window._sponsorList.length : (await db.collection('sponsors').get()).size;
      await db.collection('sponsors').add({...data, order: count});
    }
    toast(editId?'Patrocinador actualizado':'Patrocinador guardado','success');
    clearSponsorForm();loadSponsors();loadDashboardStats();
  } catch(e) {
    toast('Error: '+e.message,'error');
  }
}
// Orden de los patrocinadores: campo "order" (0, 1, 2…). Se cambia arrastrando la tarjeta
// o con las flechas; la web pública (página y carrusel de la portada) lo respeta.
async function persistSponsorOrder(){
  const list=window._sponsorList||[];
  const batch=db.batch(); let changed=0;
  list.forEach((s,i)=>{
    if(s.data.order!==i){ batch.update(db.collection('sponsors').doc(s.id),{order:i}); s.data.order=i; changed++; }
  });
  if(changed) await batch.commit();
  return changed;
}
async function moveSponsor(from,to){
  const list=window._sponsorList||[];
  if(from===to||from<0||to<0||from>=list.length||to>=list.length) return;
  const [moved]=list.splice(from,1);
  list.splice(to,0,moved);
  renderSponsors();
  try{
    await persistSponsorOrder();
    toast('Orden guardado','success');
  }catch(e){
    toast('No se pudo guardar el orden: '+e.message,'error');
    loadSponsors();
  }
}
function renderSponsors(){
  const grid=document.getElementById('sponsors-grid');
  const list=window._sponsorList||[];
  grid.innerHTML='';
  list.forEach((item,idx)=>{
    const s=item.data;
    const div=document.createElement('div');
    div.draggable=true;
    div.style.cssText="background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.08);border-radius:10px;padding:1rem;text-align:center;cursor:grab;transition:opacity .15s,border-color .15s;";
    div.title='Arrastra para cambiar el orden';

    div.addEventListener('dragstart',e=>{ e.dataTransfer.effectAllowed='move'; e.dataTransfer.setData('text/plain',String(idx)); div.style.opacity='.4'; });
    div.addEventListener('dragend',()=>{ div.style.opacity=''; });
    div.addEventListener('dragover',e=>{ e.preventDefault(); e.dataTransfer.dropEffect='move'; div.style.borderColor='var(--accent-bright)'; });
    div.addEventListener('dragleave',()=>{ div.style.borderColor='rgba(255,255,255,0.08)'; });
    div.addEventListener('drop',e=>{ e.preventDefault(); div.style.borderColor='rgba(255,255,255,0.08)'; moveSponsor(Number(e.dataTransfer.getData('text/plain')),idx); });

    const pos=document.createElement('div'); pos.style.cssText="font-size:.65rem;color:rgba(255,255,255,0.35);text-align:left;margin-bottom:.35rem;font-weight:700;"; pos.textContent='#'+(idx+1); div.appendChild(pos);

    if(s.logo) {
      const img=document.createElement('img'); img.src=s.logo; img.draggable=false; img.style.cssText="height:40px;object-fit:contain;margin:0 auto .75rem;display:block;";
      img.onerror=()=>img.style.display='none';
      div.appendChild(img);
    } else {
      const iconHolder=document.createElement('div'); iconHolder.style.cssText="height:40px;display:flex;align-items:center;justify-content:center;color:rgba(255,255,255,0.2);margin-bottom:.75rem;";
      const icon=createIcon('image'); icon.style.cssText="width:24px;height:24px;";
      iconHolder.appendChild(icon);
      div.appendChild(iconHolder);
    }

    const nameDiv=document.createElement('div'); nameDiv.style.cssText="font-weight:700;font-size:.85rem;color:white;margin-bottom:.25rem;"; nameDiv.textContent=s.name; div.appendChild(nameDiv);
    const catDiv=document.createElement('div'); catDiv.className="badge badge-blue"; catDiv.style.cssText="margin-bottom:.75rem;"; catDiv.textContent=s.category||'colaborador'; div.appendChild(catDiv);

    const actionDiv=document.createElement('div'); actionDiv.style.cssText="display:flex;gap:.4rem;justify-content:center;";
    const mkBtn=(cls,icon,title,onclick,disabled)=>{
      const b=document.createElement('button'); b.className=cls; b.title=title; b.onclick=onclick;
      if(disabled){ b.disabled=true; b.style.opacity='.3'; b.style.cursor='default'; }
      const i=document.createElement('i'); i.setAttribute('data-feather',icon); b.appendChild(i); return b;
    };
    actionDiv.appendChild(mkBtn('btn btn-ghost btn-sm','chevron-left','Mover antes',()=>moveSponsor(idx,idx-1),idx===0));
    actionDiv.appendChild(mkBtn('btn btn-ghost btn-sm','edit-2','Editar',()=>editSponsor(item.id),false));
    actionDiv.appendChild(mkBtn('btn btn-danger btn-sm','trash-2','Eliminar',()=>deleteSponsor(item.id),false));
    actionDiv.appendChild(mkBtn('btn btn-ghost btn-sm','chevron-right','Mover después',()=>moveSponsor(idx,idx+1),idx===list.length-1));
    div.appendChild(actionDiv);
    grid.appendChild(div);
  });
  feather.replace();
}
async function loadSponsors(){
  const grid=document.getElementById('sponsors-grid');
  grid.innerHTML='<div style="text-align:center;padding:2rem;"><div class="spinner" style="margin:0 auto;"></div></div>';
  try{
    const snap=await db.collection('sponsors').get();
    if(snap.empty){window._sponsorList=[];grid.innerHTML='<div style="text-align:center;padding:2rem;color:rgba(255,255,255,0.3);font-size:.82rem;grid-column:1/-1;">Sin patrocinadores registrados</div>';return;}
    const list=snap.docs.map(d=>({id:d.id,data:d.data()}));
    // Con "order" primero y por ese orden; los que aún no lo tienen, al final y en el orden en que ya se veían.
    const ord=s=>Number.isFinite(s.data.order)?s.data.order:Infinity;
    list.sort((a,b)=>{const oa=ord(a),ob=ord(b); return oa===ob?0:(oa<ob?-1:1);});
    window._sponsorList=list;
    renderSponsors();
    // Deja numerados 0..n-1 los que no lo estaban (la primera vez que se abre esta sección)
    persistSponsorOrder().catch(e=>console.warn('[admin] No se pudo numerar los patrocinadores:',e.message));
  }catch(e){grid.innerHTML=`<div style="color:#f87171;font-size:.8rem;padding:1rem;grid-column:1/-1;">Error: ${e.message}</div>`;}
}
async function editSponsor(id){
  const doc=await db.collection('sponsors').doc(id).get();if(!doc.exists)return;const s=doc.data();
  document.getElementById('sponsor-edit-id').value=id;document.getElementById('sponsor-name').value=s.name||'';document.getElementById('sponsor-logo').value=s.logo||'';document.getElementById('sponsor-url').value=s.url||'';document.getElementById('sponsor-category').value=s.category||'principal';
  document.getElementById('sponsor-form-title').textContent='Editar patrocinador';
}
async function deleteSponsor(id){if(!confirm('Eliminar este patrocinador?'))return;const snap=await db.collection('sponsors').doc(id).get();const logo=snap.exists?(snap.data().logo||''):'';await db.collection('sponsors').doc(id).delete();await deleteStorageFileByUrl(logo,'sponsors');toast('Patrocinador eliminado','success');loadSponsors();loadDashboardStats();}
function clearSponsorForm(){['sponsor-edit-id','sponsor-name','sponsor-logo','sponsor-url','sponsor-logo-file'].forEach(id=>{const el=document.getElementById(id);if(el)el.value='';});const lbl=document.getElementById('sponsor-logo-filename');if(lbl)lbl.textContent='';document.getElementById('sponsor-category').value='principal';document.getElementById('sponsor-form-title').textContent='Nuevo patrocinador';}

// ── EQUIPOS DE BASE ──
// Enlaces a las ligas de cada categoría (cantera), gestionados igual que
// Patrocinadores. "url" puede quedar vacío hasta que se tenga el enlace real:
// la web pública lo muestra igualmente, solo que sin botón activo.
async function saveBaseTeam(){
  const name=document.getElementById('baseteam-name').value?.trim();
  if(!name){toast('El nombre es obligatorio','error');return;}
  const data={
    name,
    url:document.getElementById('baseteam-url').value?.trim()||'',
    order:parseInt(document.getElementById('baseteam-order').value,10)||0
  };
  const editId=document.getElementById('baseteam-edit-id').value;
  try{
    if(editId) await db.collection('baseTeams').doc(editId).update(data);
    else await db.collection('baseTeams').add(data);
    toast(editId?'Equipo actualizado':'Equipo añadido','success');
    clearBaseTeamForm();loadBaseTeams();
  }catch(e){toast('Error: '+e.message,'error');}
}

async function bulkAddBaseTeams(){
  const raw=document.getElementById('baseteam-bulk').value;
  const names=raw.split('\n').map(l=>l.trim()).filter(Boolean);
  if(!names.length){toast('Pega al menos un nombre','error');return;}
  try{
    const snap=await db.collection('baseTeams').get();
    let order=snap.size;
    for(const name of names){
      await db.collection('baseTeams').add({name,url:'',order:order++});
    }
    toast(`${names.length} equipo(s) añadido(s)`,'success');
    document.getElementById('baseteam-bulk').value='';
    loadBaseTeams();
  }catch(e){toast('Error: '+e.message,'error');}
}

async function loadBaseTeams(){
  const list=document.getElementById('baseteams-list');
  list.innerHTML='<div style="text-align:center;padding:2rem;"><div class="spinner" style="margin:0 auto;"></div></div>';
  try{
    const snap=await db.collection('baseTeams').get();
    if(snap.empty){list.innerHTML='<div style="text-align:center;padding:2rem;color:rgba(255,255,255,0.3);font-size:.82rem;">Sin equipos de base registrados</div>';return;}

    const docs=snap.docs.slice().sort((a,b)=>(a.data().order||0)-(b.data().order||0));

    list.innerHTML='';
    docs.forEach(doc=>{
      const t=doc.data();
      const row=document.createElement('div');
      row.style.cssText="display:flex;justify-content:space-between;align-items:center;padding:.85rem 1rem;background:rgba(255,255,255,0.03);border-radius:8px;margin-bottom:.5rem;gap:1rem;";

      const info=document.createElement('div');
      const nameDiv=document.createElement('div'); nameDiv.style.cssText="font-weight:700;color:white;font-size:.9rem;"; nameDiv.textContent=t.name;
      const urlDiv=document.createElement('div'); urlDiv.style.cssText="font-size:.78rem;color:rgba(255,255,255,0.4);margin-top:.15rem;word-break:break-all;";
      urlDiv.textContent=t.url ? t.url : 'Sin enlace todavía';
      info.appendChild(nameDiv); info.appendChild(urlDiv);

      const actions=document.createElement('div'); actions.style.cssText="display:flex;gap:.4rem;flex-shrink:0;";
      const btnEdit=document.createElement('button'); btnEdit.className="btn btn-ghost btn-sm"; btnEdit.onclick=()=>editBaseTeam(doc.id);
      const iconEdit=document.createElement('i'); iconEdit.setAttribute('data-feather','edit-2'); btnEdit.appendChild(iconEdit);
      const btnDelete=document.createElement('button'); btnDelete.className="btn btn-danger btn-sm"; btnDelete.onclick=()=>deleteBaseTeam(doc.id);
      const iconDelete=document.createElement('i'); iconDelete.setAttribute('data-feather','trash-2'); btnDelete.appendChild(iconDelete);
      actions.appendChild(btnEdit); actions.appendChild(btnDelete);

      row.appendChild(info); row.appendChild(actions);
      list.appendChild(row);
    });

    feather.replace();
  }catch(e){list.innerHTML=`<div style="color:#f87171;font-size:.8rem;padding:1rem;">Error: ${e.message}</div>`;}
}

async function editBaseTeam(id){
  const doc=await db.collection('baseTeams').doc(id).get();if(!doc.exists)return;const t=doc.data();
  document.getElementById('baseteam-edit-id').value=id;
  document.getElementById('baseteam-name').value=t.name||'';
  document.getElementById('baseteam-url').value=t.url||'';
  document.getElementById('baseteam-order').value=t.order||0;
  document.getElementById('baseteam-form-title').textContent='Editar equipo de base';
}

async function deleteBaseTeam(id){
  if(!confirm('¿Eliminar este equipo de base?'))return;
  await db.collection('baseTeams').doc(id).delete();
  toast('Equipo eliminado','success');loadBaseTeams();
}

function clearBaseTeamForm(){
  ['baseteam-edit-id','baseteam-name','baseteam-url','baseteam-order'].forEach(id=>{const el=document.getElementById(id);if(el)el.value='';});
  document.getElementById('baseteam-form-title').textContent='Nuevo equipo de base';
}

// ── IMÁGENES ──
let savedImages=JSON.parse(localStorage.getItem('admin-images')||'[]');
function addImageToGallery(){const url=document.getElementById('img-url-input').value.trim();if(!url)return;savedImages.push(url);localStorage.setItem('admin-images',JSON.stringify(savedImages));renderImageGallery();document.getElementById('img-url-input').value='';}
function renderImageGallery(){
  const grid=document.getElementById('image-gallery');if(!grid)return;
  if(!savedImages.length){grid.innerHTML='<div style="text-align:center;padding:2rem;color:rgba(255,255,255,0.2);font-size:.8rem;grid-column:1/-1;">Las URLs de imágenes guardadas aparecen aquí</div>';return;}
  grid.innerHTML=savedImages.map((url,i)=>`<div style="position:relative;border-radius:8px;overflow:hidden;aspect-ratio:1;"><img src="${url}" style="width:100%;height:100%;object-fit:cover;"><div style="position:absolute;inset:0;background:rgba(0,0,0,0.5);opacity:0;transition:opacity .2s;display:flex;align-items:center;justify-content:center;gap:.5rem;" onmouseenter="this.style.opacity=1" onmouseleave="this.style.opacity=0"><button onclick="copyImageUrl('${url}')" class="btn btn-ghost btn-sm"><i data-feather="copy"></i></button><button onclick="removeImage(${i})" class="btn btn-danger btn-sm"><i data-feather="trash-2"></i></button></div></div>`).join('');
  feather.replace();
}
function copyImageUrl(url){navigator.clipboard.writeText(url);toast('URL copiada','success');}
function removeImage(i){savedImages.splice(i,1);localStorage.setItem('admin-images',JSON.stringify(savedImages));renderImageGallery();}
// ── EDITAR PARTIDO MODAL ──
let editingMatchIndex = null;
function openEditMatchModal(idx) {
  if (!currentDBData) return;
  const matches = currentDBData.results || [];
  const m = matches[idx];
  if (!m) return;
  
  editingMatchIndex = idx;
  document.getElementById('edit-match-index').value = idx;
  document.getElementById('edit-match-journey').value = m.journey || 1;
  document.getElementById('edit-match-home').value = m.home || '';
  document.getElementById('edit-match-away').value = m.away || '';
  document.getElementById('edit-match-date').value = m.date || '';
  document.getElementById('edit-match-time').value = m.time || '';
  document.getElementById('edit-match-venue').value = m.venue || '';
  document.getElementById('edit-match-score').value = m.score || '';
  
  document.getElementById('edit-match-modal').style.display = 'flex';
  if (typeof feather !== 'undefined') feather.replace();
}

function closeEditMatchModal() {
  document.getElementById('edit-match-modal').style.display = 'none';
}

async function saveMatchChanges() {
  if (editingMatchIndex === null || !currentDBData) return;
  const idx = editingMatchIndex;
  const matches = currentDBData.results || [];
  const m = matches[idx];
  if (!m) return;
  
  const journey = parseInt(document.getElementById('edit-match-journey').value, 10) || 1;
  const date = document.getElementById('edit-match-date').value.trim() || 'Pendiente';
  const time = document.getElementById('edit-match-time').value.trim() || 'Pendiente';
  const venue = document.getElementById('edit-match-venue').value.trim() || 'Pabellon';
  const score = document.getElementById('edit-match-score').value.trim();
  
  m.journey = journey;
  m.date = date;
  m.time = time;
  m.venue = venue;
  m.score = score;
  m.status = (score && score.toLowerCase() !== 'vs' && score.trim() !== '') ? 'Finalizado' : 'Programado';
  
  // Recalcular clasificación
  const newStandings = AdminLogic.calculateStandings(matches, currentDBData.teams);
  const catId = document.getElementById('comp-category').value;
  
  try {
    const btn = document.querySelector('#edit-match-modal .btn-primary');
    const oldHTML = btn.innerHTML;
    btn.innerHTML = '<div class="spinner"></div>';
    btn.disabled = true;
    
    await db.collection('competitions').doc(catId).set(
      AdminLogic.generateCategoryData(currentDBData.name, currentDBData.competition, currentDBData.season, matches, newStandings, currentDBData.teams)
    );
    
    currentDBData.results = matches;
    currentDBData.standings = newStandings;
    
    toast('Partido actualizado con éxito.', 'success');
    closeEditMatchModal();
    renderResultsTable(matches);
    const filterJ = document.getElementById('filter-journey').value;
    if (filterJ) filterResults();
  } catch(e) {
    toast('Error al guardar: ' + e.message, 'error');
  } finally {
    const btn = document.querySelector('#edit-match-modal .btn-primary');
    btn.innerHTML = '<i data-feather="save"></i> Guardar cambios';
    btn.disabled = false;
    if (typeof feather !== 'undefined') feather.replace();
  }
}

async function updateCompMetadata() {
  if (!currentDBData) return;
  const catId = document.getElementById('comp-category').value;
  const competition = document.getElementById('comp-competition-name').value.trim() || 'Pendiente';
  const season = document.getElementById('comp-season-name').value.trim() || '2025/26';
  
  currentDBData.competition = competition;
  currentDBData.season = season;
  
  try {
    const btn = document.querySelector('[onclick="updateCompMetadata()"]');
    btn.innerHTML = '<div class="spinner"></div>';
    btn.disabled = true;
    
    await db.collection('competitions').doc(catId).set(
      AdminLogic.generateCategoryData(currentDBData.name, competition, season, currentDBData.results || [], currentDBData.standings || [], currentDBData.teams || [])
    );
    
    toast('¡Competición y temporada actualizadas!', 'success');
  } catch(e) {
    toast('Error: ' + e.message, 'error');
  } finally {
    const btn = document.querySelector('[onclick="updateCompMetadata()"]');
    btn.innerHTML = '<i data-feather="save"></i> Actualizar competición y temp.';
    btn.disabled = false;
    if (typeof feather !== 'undefined') feather.replace();
  }
}

function displayCalendarPreview(matches, teams){
  document.getElementById('preview-area').style.display='block';
  document.getElementById('match-count').textContent=`${matches.length} partidos`;
  document.getElementById('parsed-results').innerHTML=`
    <div style="margin-bottom:1rem;font-size:.82rem;color:rgba(255,255,255,0.6);">
      <strong>Equipos detectados (${teams.length}):</strong> ${teams.join(', ')}
    </div>
    <div style="font-size:.78rem;opacity:.5;margin-bottom:.5rem;">Vista previa de los primeros partidos:</div>
    ` + matches.slice(0, 8).map(m=>`
    <div style="background:rgba(255,255,255,0.04);padding:.65rem .875rem;border-radius:8px;border:1px solid rgba(255,255,255,0.06);margin-bottom:.5rem;display:flex;justify-content:space-between;align-items:center;font-size:.82rem;">
      <span style="color:rgba(255,255,255,0.5);">J${m.journey} (${m.date})</span>
      <span style="font-weight:600;color:white;">${m.home}</span>
      <span style="font-family:'Archivo',sans-serif;font-weight:900;color:var(--accent-bright);padding:.2rem .6rem;background:rgba(18,85,201,0.2);border-radius:4px;">${m.score}</span>
      <span style="font-weight:600;color:white;">${m.away}</span>
    </div>`).join('') + (matches.length > 8 ? `<div style="text-align:center;font-size:.75rem;opacity:.5;padding:.5rem;">... y ${matches.length - 8} partidos más</div>` : '');
  
  const initialStandings = AdminLogic.calculateStandings(matches, teams);
  document.getElementById('standings-summary').textContent=`El calendario completo sustituirá los resultados y registrará ${teams.length} equipos oficiales.`;
  window.finalData=AdminLogic.generateCategoryData(currentDBData.name, currentDBData.competition, currentDBData.season, matches, initialStandings, teams);
}

// ── ESCUDOS RIVALES ──
let globalTeamLogos = {};
let uniqueTeamsSet = new Set();
let currentEditingTeam = '';

async function renderEscudosRivales() {
  const container = document.getElementById('escudos-list');
  container.innerHTML = '<div class="spinner" style="margin: 3rem auto;"></div>';
  
  try {
    // 1. Fetch logos from competitions/teamLogos
    const docRef = await db.collection('competitions').doc('teamLogos').get();
    if (docRef.exists) {
      globalTeamLogos = docRef.data();
    }
    
    // 2. Fetch all teams from all competitions
    uniqueTeamsSet.clear();
    const compSnap = await db.collection('competitions').get();
    compSnap.forEach(doc => {
      const data = doc.data();
      if (data.teams && Array.isArray(data.teams)) {
        data.teams.forEach(t => {
          const norm = AdminLogic.normalizeTeamName(t);
          if (norm && !norm.includes('TOLOSA')) { // Ignore Tolosa CF (has its own logo)
            uniqueTeamsSet.add(norm);
          }
        });
      }
    });
    
    // 3. Render grid
    if (uniqueTeamsSet.size === 0) {
      container.innerHTML = '<div style="color:var(--text-secondary);">No se encontraron equipos rivales en la base de datos. Sube una clasificación primero.</div>';
      return;
    }
    
    let html = '';
    const sortedTeams = Array.from(uniqueTeamsSet).sort();
    sortedTeams.forEach(team => {
      const logoUrl = globalTeamLogos[team] || '';
      const hasLogo = !!logoUrl;
      const svgStr = encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="rgba(255,255,255,0.2)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg>');
      const displayLogo = hasLogo ? logoUrl : 'data:image/svg+xml;utf8,' + svgStr;
      
      html += `
        <div class="stat-card" style="cursor:pointer; display:flex; align-items:center; gap:1rem; padding:1rem; transition:transform 0.2s; position:relative;" onclick="openEditEscudoModal('${team.replace(/'/g, "\\'")}')" onmouseover="this.style.transform='translateY(-2px)'" onmouseout="this.style.transform='translateY(0)'">
          <div style="width:40px;height:40px;flex-shrink:0;border-radius:6px;background:rgba(255,255,255,0.05);display:flex;align-items:center;justify-content:center;padding:4px;">
            <img src="${displayLogo}" style="width:100%;height:100%;object-fit:contain; ${hasLogo ? '' : 'opacity:0.5;'}">
          </div>
          <div style="flex:1;min-width:0;">
            <div style="font-weight:600;font-size:.9rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${team}</div>
            <div style="font-size:.7rem;color:${hasLogo ? 'var(--accent-bright)' : 'var(--text-secondary)'};font-weight:700;text-transform:uppercase;">
              ${hasLogo ? 'Escudo asignado' : 'Falta escudo'}
            </div>
          </div>
          ${!hasLogo ? '<div style="position:absolute;top:-4px;right:-4px;width:12px;height:12px;background:#ef4444;border-radius:50%;box-shadow:0 0 0 3px var(--surface);"></div>' : ''}
        </div>
      `;
    });
    container.innerHTML = html;
  } catch(e) {
    container.innerHTML = `<div style="color:#ef4444;">Error: ${e.message}</div>`;
  }
}

function openEditEscudoModal(team) {
  currentEditingTeam = team;
  document.getElementById('edit-escudo-team').textContent = team;
  document.getElementById('edit-escudo-file').value = '';
  
  const currentLogo = globalTeamLogos[team];
  const preview = document.getElementById('edit-escudo-preview');
  if (currentLogo) {
    preview.innerHTML = `<img src="${currentLogo}" style="width:100%;height:100%;object-fit:contain;">`;
  } else {
    preview.innerHTML = '<i data-feather="shield" style="opacity:0.3;width:32px;height:32px;"></i>';
    if (typeof feather !== 'undefined') feather.replace();
  }
  
  document.getElementById('edit-escudo-modal').style.display = 'flex';
}

function closeEditEscudoModal() {
  document.getElementById('edit-escudo-modal').style.display = 'none';
}

async function saveEscudo() {
  const fileInput = document.getElementById('edit-escudo-file');
  const file = fileInput.files[0];
  if (!file) {
    toast('Selecciona una imagen', 'error');
    return;
  }
  if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
    toast('Formato no permitido. Usa PNG, JPG, WEBP o GIF.', 'error');
    return;
  }
  if (file.size > MAX_IMAGE_SIZE) {
    toast('La imagen pesa demasiado (máx. 5MB).', 'error');
    return;
  }

  const btn = document.getElementById('btn-save-escudo');
  btn.innerHTML = '<div class="spinner"></div>';
  btn.disabled = true;
  
  try {
    // 1. Upload to Storage (el escudo se reduce a 300 px: se muestra a 20-80 px)
    let fileToUpload = file;
    try { fileToUpload = await resizeImageFile(file, MAX_SIDE_BY_FOLDER.escudos); } catch(e) {}
    const storageRef = firebase.storage().ref();
    const ext = fileToUpload.name.split('.').pop();
    const fileName = `escudos/${Date.now()}_${currentEditingTeam.replace(/[^a-zA-Z0-9]/g, '')}.${ext}`;
    const fileRef = storageRef.child(fileName);
    
    await fileRef.put(fileToUpload);
    const downloadURL = await fileRef.getDownloadURL();
    
    // 2. Save to Firestore
    globalTeamLogos[currentEditingTeam] = downloadURL;
    await db.collection('competitions').doc('teamLogos').set(globalTeamLogos, { merge: true });
    
    toast('Escudo guardado con éxito', 'success');
    closeEditEscudoModal();
    renderEscudosRivales(); // Refresh grid
  } catch(e) {
    toast('Error: ' + e.message, 'error');
  } finally {
    btn.innerHTML = '<i data-feather="upload"></i> Subir y Guardar';
    btn.disabled = false;
    if (typeof feather !== 'undefined') feather.replace();
  }
}

// Hook showSection to load Escudos data when opened
const originalShowSection = window.showSection;
window.showSection = function(id) {
  // Update sectionTitles dynamically for our custom section
  if(typeof sectionTitles !== 'undefined') {
    sectionTitles['escudos'] = 'Escudos Rivales';
  }

  if (originalShowSection) originalShowSection(id);
  
  // Custom logic
  if (id === 'escudos') {
    renderEscudosRivales();
  }
}

// admin.html comprueba esta marca para avisar si el panel no ha cargado.
window.adminReady=true;
