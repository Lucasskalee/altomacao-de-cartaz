import { invoke, isTauri } from '@tauri-apps/api/core';

function selectPsdInBrowser(): Promise<{ name: string; path: string; buffer: ArrayBuffer } | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.psd';
    input.style.display = 'none';
    let settled = false;
    const cleanup = () => {
      window.removeEventListener('focus', onWindowFocus);
      input.remove();
    };
    const onWindowFocus = () => {
      setTimeout(() => {
        if (!settled) {
          settled = true;
          cleanup();
          resolve(null);
        }
      }, 400);
    };
    input.onchange = async () => {
      if (settled) return;
      settled = true;
      cleanup();
      const file = input.files?.[0];
      if (!file) {
        resolve(null);
        return;
      }
      try {
        const buffer = await file.arrayBuffer();
        resolve({ name: file.name || 'arte.psd', path: file.name || 'arte.psd', buffer });
      } catch (err) {
        reject(err);
      }
    };
    document.body.appendChild(input);
    window.addEventListener('focus', onWindowFocus, { once: true });
    input.click();
  });
}

export async function selectPsd(): Promise<{name:string;path:string;buffer:ArrayBuffer} | null> {
  if (!isTauri()) {
    if (typeof document !== 'undefined' && typeof window !== 'undefined') {
      return selectPsdInBrowser();
    }
    throw new Error('Abra o aplicativo desktop para selecionar um PSD local.');
  }
  const path=await invoke<string | null>('choose_psd'); if (!path) return null;
  const buffer=await invoke<ArrayBuffer>('read_psd',{path});
  return {name:path.split(/[\\/]/).pop() || 'arte.psd',path,buffer};
}

export async function readPsdByPath(path: string): Promise<{name:string;path:string;buffer:ArrayBuffer}> {
  if (!isTauri()) throw new Error('Abra o aplicativo desktop para ler um PSD local.');
  const buffer=await invoke<ArrayBuffer>('read_psd_path',{path});
  return {name:path.split(/[\\/]/).pop() || 'arte.psd',path,buffer};
}

export async function openInPhotoshop(psdPath: string): Promise<boolean> {
  if (!isTauri()) return false;
  return invoke<boolean>('open_in_photoshop', { psdPath });
}

