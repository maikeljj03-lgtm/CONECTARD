import { platformBrowserDynamic } from '@angular/platform-browser-dynamic';

import { AppModule } from './app/app.module';
import { currentLanguage } from './app/core/i18n/i18n';

/** En inglés o creole, carga el diccionario y el traductor de pantallas antes de mostrar la app (RF-56). */
async function startTranslation(): Promise<void> {
  const language = currentLanguage();
  if (language === 'es') return;
  try {
    const [{ PHRASES }, { PhraseBook, startDomTranslation }] = await Promise.all([
      import('./app/core/i18n/phrases'),
      import('./app/core/i18n/dom-translator'),
    ]);
    startDomTranslation(new PhraseBook(PHRASES, language === 'en' ? 1 : 2), document.documentElement);
  } catch (error) {
    // Sin el diccionario la app funciona igual, en español.
    console.error('No se pudo cargar la traducción', error);
  }
}

startTranslation()
  .then(() => platformBrowserDynamic().bootstrapModule(AppModule))
  .catch((err) => console.log(err));
