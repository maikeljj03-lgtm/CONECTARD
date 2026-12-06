import { plainText, splitRoutes } from './assistant-chat.component';

describe('Asistente (RF-47): formato de los mensajes', () => {
  it('convierte las rutas de la app en enlaces y deja el resto como texto', () => {
    expect(splitRoutes('Entra a /reportes/nuevo y luego a /explorar.')).toEqual([
      { text: 'Entra a ', route: null },
      { text: '/reportes/nuevo', route: '/reportes/nuevo' },
      { text: ' y luego a ', route: null },
      { text: '/explorar', route: '/explorar' },
      { text: '.', route: null },
    ]);
  });

  it('no convierte rutas desconocidas ni trozos de otras rutas', () => {
    expect(splitRoutes('Mira /admin o /explorarx o https://x.do/perfil/otro')).toEqual([
      { text: 'Mira /admin o /explorarx o https://x.do/perfil/otro', route: null },
    ]);
    expect(splitRoutes('')).toEqual([]);
  });

  it('no interpreta HTML: el texto queda tal cual', () => {
    const parts = splitRoutes('<img src=x onerror=alert(1)> /perfil');
    expect(parts[0]).toEqual({ text: '<img src=x onerror=alert(1)> ', route: null });
    expect(parts[1].route).toBe('/perfil');
  });

  it('quita marcas de Markdown sueltas', () => {
    expect(plainText('**Importante**: hazlo así\n## Pasos\n- Uno\n* Dos')).toBe('Importante: hazlo así\nPasos\n• Uno\n• Dos');
  });
});

import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AiError, AiService, type ChatTurn } from '../../../core/services/ai.service';
import { AuthService } from '../../../core/services/auth.service';
import { AssistantChatComponent } from './assistant-chat.component';

describe('Asistente: preguntar con una foto', () => {
  let calls: Array<{ messages: ChatTurn[]; photo: Blob | null | undefined }>;
  let fail: boolean;
  let chat: AssistantChatComponent;
  const revoked: string[] = [];

  beforeEach(() => {
    calls = [];
    fail = false;
    revoked.length = 0;
    sessionStorage.clear();
    let next = 0;
    URL.createObjectURL = () => `blob:vista-${++next}`;
    URL.revokeObjectURL = (url: string) => void revoked.push(url);
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: ChangeDetectorRef, useValue: { markForCheck: () => undefined } },
        { provide: AuthService, useValue: {} },
        {
          provide: AiService,
          useValue: {
            chat: async (messages: ChatTurn[], photo?: Blob | null) => {
              calls.push({ messages: messages.map((m) => ({ ...m })), photo });
              if (fail) throw new AiError('El asistente está ocupado ahora mismo.');
              return { reply: 'Se ve un bache. Repórtalo en /reportes/nuevo.', remaining: 30 };
            },
          },
        },
      ],
    });
    chat = TestBed.runInInjectionContext(() => new AssistantChatComponent());
    (chat as unknown as { storageKey: string }).storageKey = 'conectard-asistente:u1';
  });

  const choose = (file: File) => chat.onPhotoSelected({ target: { files: [file], value: 'x' } } as unknown as Event);
  const jpeg = () => new File([new Uint8Array([1, 2, 3])], 'bache.jpg', { type: 'image/jpeg' });

  it('muestra la vista previa y deja enviar solo con la foto', () => {
    expect(chat.canSend).toBe(false);
    choose(jpeg());
    expect(chat.photoPreview).toBe('blob:vista-1');
    expect(chat.canSend).toBe(true);
  });

  it('envía la foto con la pregunta y usa una pregunta por defecto si no se escribe nada', async () => {
    const file = jpeg();
    choose(file);
    await chat.send();
    expect(calls).toHaveLength(1);
    expect(calls[0].photo).toBe(file);
    expect(calls[0].messages.at(-1)?.content).toContain('foto');
    expect(chat.messages[0].photoUrl).toBe('blob:vista-1');
    expect(chat.messages[0].hadPhoto).toBe(true);
    expect(chat.messages.at(-1)?.role).toBe('assistant');
    expect(chat.photo).toBeNull();
    expect(chat.photoPreview).toBe('');
  });

  it('la siguiente pregunta ya no lleva la foto', async () => {
    choose(jpeg());
    chat.draft = '¿Esto es un bache?';
    await chat.send();
    chat.draft = '¿Y quién lo arregla?';
    await chat.send();
    expect(calls[1].photo).toBeNull();
  });

  it('si falla, al reintentar manda la misma foto', async () => {
    const file = jpeg();
    choose(file);
    chat.draft = 'Mira esto';
    fail = true;
    await chat.send();
    expect(chat.error).toContain('ocupado');
    fail = false;
    await chat.retry();
    expect(calls).toHaveLength(2);
    expect(calls[1].photo).toBe(file);
  });

  it('no guarda la foto en el navegador, solo la marca', async () => {
    choose(jpeg());
    chat.draft = 'Mira esto';
    await chat.send();
    const stored = JSON.parse(sessionStorage.getItem('conectard-asistente:u1') ?? '[]') as ChatTurn[];
    expect(stored[0].hadPhoto).toBe(true);
    expect(stored[0].photoUrl).toBeUndefined();
    expect(JSON.stringify(stored)).not.toContain('blob:');
  });

  it('rechaza archivos que no son imágenes o muy grandes', () => {
    choose(new File(['hola'], 'nota.txt', { type: 'text/plain' }));
    expect(chat.photo).toBeNull();
    expect(chat.error).toBeTruthy();
    const big = jpeg();
    Object.defineProperty(big, 'size', { value: 26 * 1024 * 1024 });
    choose(big);
    expect(chat.photo).toBeNull();
  });

  it('quitar la foto o empezar de nuevo libera la memoria', async () => {
    choose(jpeg());
    chat.removePhoto();
    expect(revoked).toContain('blob:vista-1');
    choose(jpeg());
    chat.draft = 'Mira';
    await chat.send();
    chat.clear();
    expect(revoked).toContain('blob:vista-2');
    expect(chat.messages).toEqual([]);
  });
});
