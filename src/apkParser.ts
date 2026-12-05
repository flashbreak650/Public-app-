import JSZip from 'jszip';

export interface ParsedApkInfo {
  appName: string;
  packageName: string;
  versionName: string;
  versionCode: string;
  minSdk: string;
  formattedSize: string;
  iconBytes: Uint8Array | null;
  iconMime: string;
  iconName: string;
}

const RES_STRING_POOL_TYPE = 0x0001;
const RES_TABLE_TYPE = 0x0002;
const RES_XML_START_ELEMENT_TYPE = 0x0102;
const RES_TABLE_PACKAGE_TYPE = 0x0200;
const RES_TABLE_TYPE_TYPE = 0x0201;

const TYPE_REFERENCE = 0x01;
const TYPE_STRING = 0x03;
const TYPE_INT_DEC = 0x10;
const TYPE_INT_HEX = 0x11;

export function formatApkSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.ceil(bytes / 1024))} KB`;
}

function formatAndroidMinSdk(sdk: number): string {
  const map: Record<number, string> = {
    21: 'Android 5.0+',
    22: 'Android 5.1+',
    23: 'Android 6.0+',
    24: 'Android 7.0+',
    25: 'Android 7.1+',
    26: 'Android 8.0+',
    27: 'Android 8.1+',
    28: 'Android 9+',
    29: 'Android 10+',
    30: 'Android 11+',
    31: 'Android 12+',
    32: 'Android 12L+',
    33: 'Android 13+',
    34: 'Android 14+',
    35: 'Android 15+',
  };
  return map[sdk] || (sdk > 0 ? `API ${sdk}+` : '');
}

function readLength8(view: DataView, offset: number): { length: number; next: number } {
  let len = view.getUint8(offset);
  if ((len & 0x80) !== 0) {
    const low = view.getUint8(offset + 1);
    len = ((len & 0x7f) << 8) | low;
    return { length: len, next: offset + 2 };
  }
  return { length: len, next: offset + 1 };
}

function readLength16(view: DataView, offset: number): { length: number; next: number } {
  let len = view.getUint16(offset, true);
  if ((len & 0x8000) !== 0) {
    const low = view.getUint16(offset + 2, true);
    len = ((len & 0x7fff) << 16) | low;
    return { length: len, next: offset + 4 };
  }
  return { length: len, next: offset + 2 };
}

function parseStringPool(bytes: Uint8Array, chunkStart: number): { strings: string[]; chunkSize: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunkSize = view.getUint32(chunkStart + 4, true);
  const stringCount = view.getUint32(chunkStart + 8, true);
  const flags = view.getUint32(chunkStart + 16, true);
  const stringsStart = view.getUint32(chunkStart + 20, true);
  const isUtf8 = (flags & 0x100) !== 0;

  const offsetsBase = chunkStart + 28;
  const dataBase = chunkStart + stringsStart;
  const utf8Decoder = new TextDecoder('utf-8');
  const utf16Decoder = new TextDecoder('utf-16le');
  const strings: string[] = new Array(stringCount);

  for (let i = 0; i < stringCount; i++) {
    const relOffset = view.getUint32(offsetsBase + i * 4, true);
    const pos = dataBase + relOffset;
    if (pos >= chunkStart + chunkSize) {
      strings[i] = '';
      continue;
    }

    if (isUtf8) {
      const charInfo = readLength8(view, pos);
      const byteInfo = readLength8(view, charInfo.next);
      const end = Math.min(byteInfo.next + byteInfo.length, bytes.length);
      strings[i] = utf8Decoder.decode(bytes.subarray(byteInfo.next, end));
    } else {
      const charInfo = readLength16(view, pos);
      const byteLen = charInfo.length * 2;
      const end = Math.min(charInfo.next + byteLen, bytes.length);
      strings[i] = utf16Decoder.decode(bytes.subarray(charInfo.next, end));
    }
  }

  return { strings, chunkSize };
}

interface ResourceEntry {
  value: string;
  density: number;
}

function parseResourcesArsc(bytes: Uint8Array): Map<number, ResourceEntry[]> {
  const results = new Map<number, ResourceEntry[]>();
  if (bytes.length < 12) return results;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rootType = view.getUint16(0, true);
  if (rootType !== RES_TABLE_TYPE) return results;

  const rootHeaderSize = view.getUint16(2, true);
  let cursor = rootHeaderSize;
  let globalPool: string[] = [];

  while (cursor + 8 <= bytes.length) {
    const chunkType = view.getUint16(cursor, true);
    const chunkHeaderSize = view.getUint16(cursor + 2, true);
    const chunkSize = view.getUint32(cursor + 4, true);
    if (chunkSize < 8 || cursor + chunkSize > bytes.length) break;

    if (chunkType === RES_STRING_POOL_TYPE && globalPool.length === 0) {
      globalPool = parseStringPool(bytes, cursor).strings;
    } else if (chunkType === RES_TABLE_PACKAGE_TYPE) {
      const packageId = view.getUint32(cursor + 8, true) & 0xff;
      let subCursor = cursor + chunkHeaderSize;
      const packageEnd = cursor + chunkSize;

      while (subCursor + 8 <= packageEnd) {
        const subType = view.getUint16(subCursor, true);
        const subHeaderSize = view.getUint16(subCursor + 2, true);
        const subSize = view.getUint32(subCursor + 4, true);
        if (subSize < 8 || subCursor + subSize > packageEnd) break;

        if (subType === RES_TABLE_TYPE_TYPE && subCursor + 24 <= packageEnd) {
          const typeId = view.getUint8(subCursor + 8);
          const entryCount = view.getUint32(subCursor + 12, true);
          const entriesStart = view.getUint32(subCursor + 16, true);
          let density = 0;
          if (subHeaderSize >= 38 && subCursor + 38 <= packageEnd) {
            density = view.getUint16(subCursor + 36, true);
          }

          const offsetsStart = subCursor + subHeaderSize;
          const entriesBase = subCursor + entriesStart;

          for (let entryIdx = 0; entryIdx < entryCount; entryIdx++) {
            if (offsetsStart + entryIdx * 4 + 4 > packageEnd) break;
            const entryOffset = view.getUint32(offsetsStart + entryIdx * 4, true);
            if (entryOffset === 0xffffffff) continue;

            const entryPos = entriesBase + entryOffset;
            if (entryPos + 16 > subCursor + subSize) continue;

            const entrySize = view.getUint16(entryPos, true);
            const entryFlags = view.getUint16(entryPos + 2, true);
            const isComplex = (entryFlags & 0x0001) !== 0;
            if (isComplex) continue;

            const valuePos = entryPos + entrySize;
            if (valuePos + 8 > subCursor + subSize) continue;

            const dataType = view.getUint8(valuePos + 3);
            const data = view.getUint32(valuePos + 4, true);

            if (dataType === TYPE_STRING && data < globalPool.length) {
              const resId = ((packageId << 24) | (typeId << 16) | entryIdx) >>> 0;
              const strVal = globalPool[data];
              if (strVal) {
                const list = results.get(resId) || [];
                list.push({ value: strVal, density });
                results.set(resId, list);
              }
            }
          }
        }

        subCursor += subSize;
      }
    }

    cursor += chunkSize;
  }

  return results;
}

interface ManifestRawFields {
  packageName: string;
  versionName: string;
  versionCode: string;
  minSdk: number;
  labelStr: string;
  labelResId: number;
  iconStr: string;
  iconResId: number;
}

function parseBinaryManifest(bytes: Uint8Array): ManifestRawFields {
  const fields: ManifestRawFields = {
    packageName: '',
    versionName: '',
    versionCode: '',
    minSdk: 0,
    labelStr: '',
    labelResId: 0,
    iconStr: '',
    iconResId: 0,
  };

  if (bytes.length < 16) return fields;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let cursor = view.getUint16(2, true);
  let stringPool: string[] = [];

  while (cursor + 8 <= bytes.length) {
    const chunkType = view.getUint16(cursor, true);
    const chunkSize = view.getUint32(cursor + 4, true);
    if (chunkSize < 8 || cursor + chunkSize > bytes.length) break;

    if (chunkType === RES_STRING_POOL_TYPE && stringPool.length === 0) {
      stringPool = parseStringPool(bytes, cursor).strings;
    } else if (chunkType === RES_XML_START_ELEMENT_TYPE && cursor + 36 <= bytes.length) {
      const nameIdx = view.getInt32(cursor + 20, true);
      const tagName = nameIdx >= 0 && nameIdx < stringPool.length ? stringPool[nameIdx] : '';
      const attrStart = view.getUint16(cursor + 24, true);
      const attrSize = view.getUint16(cursor + 26, true) || 20;
      const attrCount = view.getUint16(cursor + 28, true);

      const attrsBase = cursor + 16 + attrStart;
      for (let i = 0; i < attrCount; i++) {
        const attrPos = attrsBase + i * attrSize;
        if (attrPos + 20 > cursor + chunkSize) break;

        const attrNameIdx = view.getInt32(attrPos + 4, true);
        const attrName = attrNameIdx >= 0 && attrNameIdx < stringPool.length ? stringPool[attrNameIdx] : '';
        const rawValueIdx = view.getInt32(attrPos + 8, true);
        const dataType = view.getUint8(attrPos + 15);
        const data = view.getUint32(attrPos + 16, true);

        const strValue =
          rawValueIdx >= 0 && rawValueIdx < stringPool.length
            ? stringPool[rawValueIdx]
            : dataType === TYPE_STRING && data < stringPool.length
            ? stringPool[data]
            : '';

        if (tagName === 'manifest') {
          if (attrName === 'package' && strValue) {
            fields.packageName = strValue;
          } else if (attrName === 'versionName' && strValue) {
            fields.versionName = strValue;
          } else if (attrName === 'versionCode' && (dataType === TYPE_INT_DEC || dataType === TYPE_INT_HEX)) {
            fields.versionCode = String(data);
          }
        } else if (tagName === 'uses-sdk') {
          if (attrName === 'minSdkVersion' && (dataType === TYPE_INT_DEC || dataType === TYPE_INT_HEX)) {
            fields.minSdk = data;
          }
        } else if (tagName === 'application') {
          if (attrName === 'label') {
            if (dataType === TYPE_REFERENCE) {
              fields.labelResId = data;
            } else if (strValue) {
              fields.labelStr = strValue;
            }
          } else if (attrName === 'icon') {
            if (dataType === TYPE_REFERENCE) {
              fields.iconResId = data;
            } else if (strValue) {
              fields.iconStr = strValue;
            }
          }
        }
      }
    }

    cursor += chunkSize;
  }

  return fields;
}

function cleanFileBaseName(fileName: string): string {
  return fileName
    .replace(/\.apk$/i, '')
    .replace(/[-_.]v?\d+(\.\d+)*(-release|-debug|-signed|-universal)?/gi, ' ')
    .replace(/[_-]+/g, ' ')
    .trim();
}

function pickBestIconPath(paths: string[]): string {
  const imagePaths = paths.filter((p) => /\.(png|webp|jpg|jpeg)$/i.test(p));
  if (!imagePaths.length) return '';

  const score = (p: string) => {
    let s = 0;
    const lower = p.toLowerCase();
    if (lower.includes('xxxhdpi')) s += 600;
    else if (lower.includes('xxhdpi')) s += 500;
    else if (lower.includes('xhdpi')) s += 400;
    else if (lower.includes('hdpi')) s += 300;
    else if (lower.includes('mdpi')) s += 200;
    if (lower.includes('ic_launcher_foreground')) s += 45;
    else if (lower.includes('ic_launcher') && !lower.includes('round') && !lower.includes('background')) s += 80;
    else if (lower.includes('ic_launcher_round')) s += 50;
    else if (lower.includes('icon')) s += 35;
    if (lower.endsWith('.png')) s += 10;
    if (lower.includes('background')) s -= 200;
    return s;
  };

  return imagePaths.slice().sort((a, b) => score(b) - score(a))[0];
}

export async function parseApkBytes(bytes: Uint8Array, fileName: string, fileSize: number): Promise<ParsedApkInfo> {
  const fallbackName = cleanFileBaseName(fileName) || 'Android App';
  const result: ParsedApkInfo = {
    appName: fallbackName,
    packageName: '',
    versionName: '1.0.0',
    versionCode: '',
    minSdk: '',
    formattedSize: formatApkSize(fileSize),
    iconBytes: null,
    iconMime: 'image/png',
    iconName: 'app-icon.png',
  };

  try {
    const zip = await JSZip.loadAsync(bytes);
    const manifestFile = zip.file('AndroidManifest.xml');
    let manifestFields: ManifestRawFields | null = null;

    if (manifestFile) {
      const manifestBytes = await manifestFile.async('uint8array');
      manifestFields = parseBinaryManifest(manifestBytes);
      if (manifestFields.packageName) result.packageName = manifestFields.packageName;
      if (manifestFields.versionName) result.versionName = manifestFields.versionName;
      if (manifestFields.versionCode) result.versionCode = manifestFields.versionCode;
      if (manifestFields.minSdk) result.minSdk = formatAndroidMinSdk(manifestFields.minSdk);
      if (manifestFields.labelStr) result.appName = manifestFields.labelStr;
    }

    const resFile = zip.file('resources.arsc');
    let resMap: Map<number, ResourceEntry[]> | null = null;
    if (resFile && manifestFields && (manifestFields.labelResId || manifestFields.iconResId)) {
      const resBytes = await resFile.async('uint8array');
      resMap = parseResourcesArsc(resBytes);

      if (manifestFields.labelResId) {
        const labelEntries = resMap.get(manifestFields.labelResId) || [];
        const validLabel = labelEntries.find((e) => e.value && !e.value.startsWith('res/'));
        if (validLabel) {
          result.appName = validLabel.value;
        }
      }
    }

    const candidateIconPaths: string[] = [];
    if (manifestFields?.iconStr) {
      candidateIconPaths.push(manifestFields.iconStr);
    }
    if (resMap && manifestFields?.iconResId) {
      const iconEntries = resMap.get(manifestFields.iconResId) || [];
      for (const entry of iconEntries) {
        candidateIconPaths.push(entry.value);
      }
    }

    let chosenIconPath = pickBestIconPath(candidateIconPaths);
    if (!chosenIconPath) {
      const zipImageMatches: string[] = [];
      zip.forEach((relativePath, entry) => {
        if (entry.dir) return;
        if (/^res\/(mipmap|drawable)[^/]*\/.*\.(png|webp|jpg|jpeg)$/i.test(relativePath)) {
          if (/(launcher|app_icon|logo|icon)/i.test(relativePath)) {
            zipImageMatches.push(relativePath);
          }
        }
      });
      chosenIconPath = pickBestIconPath(zipImageMatches);
    }

    if (chosenIconPath) {
      const iconEntry = zip.file(chosenIconPath);
      if (iconEntry) {
        const iconBytes = await iconEntry.async('uint8array');
        const ext = chosenIconPath.split('.').pop()?.toLowerCase() || 'png';
        const mime =
          ext === 'webp' ? 'image/webp' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : 'image/png';
        result.iconBytes = iconBytes;
        result.iconMime = mime;
        result.iconName = `app-icon.${ext}`;
      }
    }
  } catch {
    // Graceful fallback
  }

  return result;
}
