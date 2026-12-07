import { dateLocale } from '../i18n/i18n';

// Distancias y tiempos relativos para listas de reportes (RF-23: ordenar por cercanía y fecha).

export interface LatLng {
  lat: number;
  lng: number;
}

/** Distancia en kilómetros entre dos puntos (fórmula del haversine). */
export function distanceKm(a: LatLng, b: LatLng): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** "350 m", "1.2 km", "48 km". */
export function formatDistance(km: number): string {
  if (km < 1) return `${Math.max(10, Math.round((km * 1000) / 10) * 10)} m`;
  if (km < 10) return `${km.toFixed(1)} km`;
  return `${Math.round(km)} km`;
}

/** "Hace un momento", "Hace 5 min", "Hace 3 h", "Hace 2 días", "12 nov". */
export function timeAgo(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  const seconds = Math.max(0, (now.getTime() - date.getTime()) / 1000);
  if (seconds < 60) return 'Hace un momento';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `Hace ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Hace ${hours} h`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'Ayer';
  if (days < 7) return `Hace ${days} días`;
  return date.toLocaleDateString(dateLocale(), { day: 'numeric', month: 'short', ...(date.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
}

/** Saludo según la hora local. */
export function greetingFor(date: Date = new Date()): string {
  const hour = date.getHours();
  if (hour < 12) return 'Buenos días';
  if (hour < 19) return 'Buenas tardes';
  return 'Buenas noches';
}

/**
 * Ubicación de la persona, rápida primero: usa la red o el Wi-Fi (responde en uno o dos segundos,
 * también en computadoras sin GPS) y solo si eso falla intenta con el GPS. Antes se pedía siempre alta
 * precisión con 12 s de espera, y en una computadora la pantalla se quedaba en "Buscando…" todo ese tiempo.
 */
export function quickPosition(geolocation: Geolocation = navigator.geolocation): Promise<GeolocationPosition> {
  const attempt = (options: PositionOptions) =>
    new Promise<GeolocationPosition>((resolve, reject) => geolocation.getCurrentPosition(resolve, reject, options));
  return attempt({ enableHighAccuracy: false, timeout: 7000, maximumAge: 5 * 60_000 }).catch((error: GeolocationPositionError) => {
    // Sin permiso no tiene sentido insistir.
    if (error?.code === 1) throw error;
    return attempt({ enableHighAccuracy: true, timeout: 10_000, maximumAge: 0 });
  });
}

/** Ubicación con GPS (para afinar en segundo plano una primera ubicación poco precisa). */
export function precisePosition(geolocation: Geolocation = navigator.geolocation): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 }));
}

/** Mensaje claro según el motivo por el que no se obtuvo la ubicación. */
export function locationErrorMessage(error: unknown): string {
  const code = (error as GeolocationPositionError | null)?.code;
  if (code === 1) return 'Permite el acceso a tu ubicación en el navegador o marca el lugar en el mapa.';
  if (code === 3) return 'Tu ubicación tardó demasiado. Marca el lugar en el mapa o inténtalo otra vez.';
  return 'No se pudo obtener tu ubicación. Marca el lugar en el mapa.';
}
