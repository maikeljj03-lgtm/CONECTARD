package com.conectard.app;

import android.content.Context;
import android.content.SharedPreferences;

/**
 * Datos que comparten la app (JavaScript) y el revisor de avisos en segundo plano.
 * La sesión de Supabase se guarda aquí (no en el WebView) para que el revisor pueda
 * usarla y renovarla con la app cerrada sin que las dos partes se pisen los tokens.
 */
final class AvisosStore {
    static final Object LOCK = new Object();
    private static final String FILE = "conectard_avisos";
    static final String ITEM_PREFIX = "item:";
    static final String SUPABASE_URL = "supabaseUrl";
    static final String SUPABASE_KEY = "supabaseKey";
    static final String STORAGE_KEY = "storageKey";
    static final String ENABLED = "enabled";
    static final String LAST_SEEN = "lastSeen";

    private AvisosStore() {}

    static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(FILE, Context.MODE_PRIVATE);
    }

    static String getItem(Context context, String key) {
        synchronized (LOCK) {
            return prefs(context).getString(ITEM_PREFIX + key, null);
        }
    }

    static void setItem(Context context, String key, String value) {
        synchronized (LOCK) {
            prefs(context).edit().putString(ITEM_PREFIX + key, value).commit();
        }
    }

    static void removeItem(Context context, String key) {
        synchronized (LOCK) {
            prefs(context).edit().remove(ITEM_PREFIX + key).commit();
        }
    }

    /** Guarda la sesión renovada solo si nadie la cambió mientras tanto (evita pisar una más nueva). */
    static boolean replaceItemIfUnchanged(Context context, String key, String expected, String value) {
        synchronized (LOCK) {
            String current = prefs(context).getString(ITEM_PREFIX + key, null);
            if (current == null || !current.equals(expected)) return false;
            prefs(context).edit().putString(ITEM_PREFIX + key, value).commit();
            return true;
        }
    }

    static String get(Context context, String key) {
        return prefs(context).getString(key, null);
    }

    static void put(Context context, String key, String value) {
        prefs(context).edit().putString(key, value).commit();
    }

    static boolean isEnabled(Context context) {
        return prefs(context).getBoolean(ENABLED, false);
    }

    static void setEnabled(Context context, boolean enabled) {
        prefs(context).edit().putBoolean(ENABLED, enabled).commit();
    }
}
