import { LOCALE_ID, NgModule, isDevMode } from '@angular/core';
import { registerLocaleData } from '@angular/common';
import localeEsDo from '@angular/common/locales/es-DO';
import localeFrHt from '@angular/common/locales/fr-HT';
import { BrowserModule } from '@angular/platform-browser';
import { Capacitor } from '@capacitor/core';
import { RouteReuseStrategy } from '@angular/router';
import { ServiceWorkerModule } from '@angular/service-worker';
import { IonicRouteStrategy } from '@ionic/angular/lazy';
import { provideIonicAngular } from '@ionic/angular';

import { AppRoutingModule } from './app-routing.module';
import { AppComponent } from './app.component';
import { dateLocale } from './core/i18n/i18n';
import { SharedModule } from './shared/shared.module';

// Fechas y números según el idioma: español dominicano (ej. "11 nov 2026"), inglés o el formato de Haití.
registerLocaleData(localeEsDo);
registerLocaleData(localeFrHt);

/** Módulo raíz: solo arranca la app. Cada sección vive en su módulo de features/. */
@NgModule({
  declarations: [AppComponent],
  imports: [
    BrowserModule,
    AppRoutingModule,
    SharedModule,
    // App instalable y con caché sin conexión (RF-48, RF-60). Solo en la versión publicada.
    // En la app nativa (Capacitor) no se usa: los archivos ya vienen dentro del APK, y la caché del
    // service worker podría seguir mostrando la versión anterior después de instalar una nueva.
    ServiceWorkerModule.register('ngsw-worker.js', { enabled: !isDevMode() && !Capacitor.isNativePlatform(), registrationStrategy: 'registerWhenStable:30000' }),
  ],
  providers: [
    provideIonicAngular(),
    { provide: RouteReuseStrategy, useClass: IonicRouteStrategy },
    { provide: LOCALE_ID, useFactory: () => dateLocale() },
  ],
  bootstrap: [AppComponent],
})
export class AppModule {}
