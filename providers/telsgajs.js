// Plugin para el servidor http://200.80.230.125:5056
// Películas: lee la lista "var movie" de ?watch=<id>&movie
// Series:    1) en ?item=<id>&serie busca el número que usa el sitio para la temporada pedida
//            2) lee la lista "var serie" de ?watch=<número de temporada>&episode
// Las URLs vienen en base64 dentro de la página.

const VERSION = '2.0.1';
// true = muestra tarjetas de diagnóstico cuando algo falla; false = las oculta
const DEBUG = false;
const BASE = 'http://200.80.230.125:5056';
const UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36';

// Decodificador base64 propio (en algunos entornos no existen atob ni Buffer)
function b64decode(input) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const str = String(input).replace(/[^A-Za-z0-9+/]/g, '');
  let out = '';
  let bits = 0;
  let acc = 0;
  for (let i = 0; i < str.length; i++) {
    acc = (acc << 6) | chars.indexOf(str[i]);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out += String.fromCharCode((acc >> bits) & 0xff);
    }
  }
  return out;
}

// Si ya es una URL se deja igual; si no, se decodifica de base64
function toUrl(value) {
  if (!value) return null;
  const v = String(value);
  if (/^https?:\/\//i.test(v)) return v;
  const d = b64decode(v);
  return /^https?:\/\//i.test(d) ? d : null;
}

function qualityFrom(name, url) {
  const file = String(url).split('?')[0].split('/').pop();
  const m = /[._ -](2160|1440|1080|720|480|360)p?[._ -]/.exec(file);
  if (m) return m[1] + 'p';
  return /4k|2160/i.test(name) ? '2160p' : 'HD';
}

function langFrom(name, url) {
  if (/lat/i.test(name) || /\.lat\./i.test(url)) return 'Latino';
  if (/sub/i.test(name) || /\.sub\./i.test(url)) return 'Subtitulado';
  if (/esp|spa|cast/i.test(name) || /\.(spa|esp)\./i.test(url)) return 'Latino';
  return name || 'Desconocido';
}

function parseVar(html, varName) {
  const re = new RegExp('var\\s+' + varName + '\\s*=\\s*(\\[[\\s\\S]*?\\])\\s*;');
  const m = re.exec(html);
  if (!m) return null;
  try {
    return JSON.parse(m[1]);
  } catch (err) {
    return null;
  }
}

function parseMovieList(html) {
  const list = parseVar(html, 'movie');
  if (list) {
    return list
      .filter((e) => e && e.stream)
      .map((e) => ({ name: e.name || '', url: toUrl(e.stream) }))
      .filter((e) => e.url);
  }
  // Respaldo: el <video src="..."> de la página
  const v = /<video[^>]+src="([^"]+)"/i.exec(html);
  return v ? [{ name: '', url: v[1] }] : [];
}

function parseEpisode(html, episode) {
  const list = parseVar(html, 'serie');
  if (!list) return [];
  const ep = list.find((e) => e && Number(e.number) === Number(episode));
  if (!ep) return [];
  const options = [
    { name: 'spa', url: toUrl(ep.mp4_spa) },
    { name: 'sub', url: toUrl(ep.mp4_sub) },
    { name: 'spa', url: toUrl(ep.hls_spa) },
    { name: 'sub', url: toUrl(ep.hls_sub) },
  ];
  return options.filter((o) => o.url);
}

function pageSeason(html) {
  const m = /var\s+season\s*=\s*'?"?(\d+)/.exec(html);
  return m ? Number(m[1]) : null;
}

// De la página de la serie saca { númeroDeTemporada: idDelSitio }
function parseSeasons(html) {
  const seasons = {};
  const re = /<a\b[^>]*href=["'](?:\.\.\/|\/)?\?item=(\d+)&(?:amp;)?season["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const text = m[2].replace(/<[^>]*>/g, ' ');
    const n = /Temporada\s*(\d+)/i.exec(text);
    if (n) seasons[Number(n[1])] = m[1];
  }
  return seasons;
}

async function getHtml(url) {
  let res;
  try {
    res = await fetch(url, { headers: { 'User-Agent': UA } });
  } catch (err) {
    throw new Error('No hubo conexion: ' + (err && err.message ? err.message : err));
  }
  if (!res.ok) throw new Error('El sitio respondio HTTP ' + res.status);
  return res.text();
}

// Tarjeta de diagnóstico: solo informa dónde falló, no es un video
function diag(step, detail, url) {
  if (!DEBUG) return [];
  const text = 'v' + VERSION + ' · ' + step + ': ' + detail;
  return [{
    name: 'Net DIAG v' + VERSION,
    title: text,
    url: url || BASE,
    quality: 'DIAG',
    headers: { 'User-Agent': UA },
  }];
}

function buildStreams(entries) {
  const seen = {};
  return entries
    .filter((e) => !seen[e.url] && (seen[e.url] = true))
    .map((e) => {
      const lang = langFrom(e.name, e.url);
      const quality = qualityFrom(e.name, e.url);
      const hls = /\.m3u8(\?|$)/i.test(e.url);
      return {
        name: 'Net ' + lang,
        title: lang + ' · ' + quality + (hls ? ' · HLS' : ''),
        url: e.url,
        quality: quality,
        headers: { 'User-Agent': UA },
      };
    });
}

async function getStreams(tmdbId, mediaType, season, episode) {
  let step = 'Inicio';
  let url = BASE;
  try {
    if (mediaType === 'movie') {
      step = 'Pagina de pelicula';
      url = BASE + '/?watch=' + tmdbId + '&movie';
      const streams = buildStreams(parseMovieList(await getHtml(url)));
      return streams.length ? streams : diag(step, 'no encontre videos (ID ' + tmdbId + ')', url);
    }

    if (mediaType === 'tv') {
      const wantedSeason = Number(season) || 1;
      const wantedEpisode = Number(episode) || 1;

      step = 'Pagina de serie';
      url = BASE + '/?item=' + tmdbId + '&serie';
      const seasons = parseSeasons(await getHtml(url));
      const found = Object.keys(seasons);
      if (!found.length) return diag(step, 'no encontre temporadas (ID ' + tmdbId + ')', url);
      const seasonId = seasons[wantedSeason];
      if (!seasonId) return diag(step, 'no esta la temporada ' + wantedSeason + '; hay: ' + found.join(', '), url);

      step = 'Pagina de episodios';
      url = BASE + '/?watch=' + seasonId + '&episode';
      const html = await getHtml(url);
      const got = pageSeason(html);
      if (got !== null && got !== wantedSeason) {
        return diag(step, 'pedi la temporada ' + wantedSeason + ' y llego la ' + got, url);
      }
      if (!parseVar(html, 'serie')) return diag(step, 'no pude leer la lista "var serie"', url);
      const streams = buildStreams(parseEpisode(html, wantedEpisode));
      return streams.length ? streams : diag(step, 'no hay video para el episodio ' + wantedEpisode, url);
    }

    return [];
  } catch (err) {
    return diag(step, err && err.message ? err.message : String(err), url);
  }
}

module.exports = { getStreams, parseMovieList, parseEpisode, parseSeasons, b64decode };
