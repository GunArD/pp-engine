'use strict';

/* ============================================================
 * Portable adventure folders
 *
 * Convention:
 *   <adventure>/ambient/        -> Ambient layer
 *   <adventure>/music/          -> Music layer
 *   <adventure>/soundeffects/   -> SFX layer
 *   <adventure>/visuals/        -> Visuals layer (images + PDFs,
 *                                  shown on the player window)
 *   <adventure>/database/       -> The Unholy Grimoire (every .json
 *                                  file in it is loaded as entries)
 *   <adventure>/settings.json   -> fade durations + volumes
 *
 * Folder names are matched case-insensitively; a few aliases are
 * accepted (ambience, sfx, effects, images, handouts, …). Anything
 * else is ignored.
 * ============================================================ */

const AUDIO_EXT = /\.(wav|mp3|ogg|oga|opus|flac|m4a|aac|weba|webm|aif|aiff)$/i;
const VISUAL_EXT = /\.(png|jpe?g|webp|gif|svg|bmp|avif|pdf)$/i;

function layerForFolderName(name) {
  const n = name.toLowerCase().replace(/[\s_\-]+/g, '');
  if (n === 'ambient' || n === 'ambience') return 'ambient';
  if (n === 'music' || n === 'musics') return 'music';
  if (n === 'soundeffects' || n === 'sfx' || n === 'effects' || n === 'sound') return 'sfx';
  if (n === 'visuals' || n === 'images' || n === 'pictures' || n === 'art' || n === 'handouts') return 'visuals';
  if (n === 'database' || n === 'databases' || n === 'db' || n === 'grimoire') return 'database';
  return null;
}

function isAudioFile(fileEntry) {
  if (fileEntry.type && fileEntry.type.startsWith('audio/')) return true;
  return AUDIO_EXT.test(fileEntry.name);
}

function isVisualFile(fileEntry) {
  if (fileEntry.type) {
    if (fileEntry.type.startsWith('image/') || fileEntry.type === 'application/pdf') return true;
  }
  return VISUAL_EXT.test(fileEntry.name);
}

/* Walk one level of subdirectories and collect files per layer.
 * Returns { ambient: [FileSystemFileHandle], music: [...], sfx: [...],
 *           visuals: [...], database: [...] } */
async function enumerateAdventureFiles(dirHandle) {
  const result = { ambient: [], music: [], sfx: [], visuals: [], database: [] };
  for await (const entry of dirHandle.values()) {
    if (!entry || entry.kind !== 'directory') continue;
    const layer = layerForFolderName(entry.name);
    if (!layer) continue;
    for await (const fileEntry of entry.values()) {
      if (!fileEntry || fileEntry.kind !== 'file') continue;
      if (layer === 'visuals') {
        if (isVisualFile(fileEntry)) result.visuals.push(fileEntry);
      } else if (layer === 'database') {
        if (/\.json$/i.test(fileEntry.name)) result.database.push(fileEntry);
      } else if (isAudioFile(fileEntry)) {
        result[layer].push(fileEntry);
      }
    }
  }
  return result;
}

/* ---------- settings.json inside the adventure folder ---------- */

async function readSettingsFile(dirHandle) {
  try {
    const fh = await dirHandle.getFileHandle('settings.json');
    const file = await fh.getFile();
    const parsed = JSON.parse(await file.text());
    return (parsed && typeof parsed === 'object') ? parsed : null;
  } catch (e) {
    return null; // missing or unreadable — not an error
  }
}

async function writeSettingsFile(dirHandle, settings) {
  const fh = await dirHandle.getFileHandle('settings.json', { create: true });
  const writable = await fh.createWritable();
  await writable.write(JSON.stringify(settings, null, 2));
  await writable.close();
}