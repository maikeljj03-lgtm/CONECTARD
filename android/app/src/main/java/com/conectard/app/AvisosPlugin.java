package com.conectard.app;

import android.Manifest;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import org.json.JSONObject;

/**
 * Puente entre la app y Android para los avisos con la app cerrada (RF-34) y para guardar
 * la sesión de Supabase donde el revisor en segundo plano también la pueda usar.
 */
@CapacitorPlugin(
    name = "ConectaAvisos",
    permissions = { @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS }) }
)
public class AvisosPlugin extends Plugin {
    private static AvisosPlugin instance;
    private static JSObject pendingOpen;

    @Override
    public void load() {
        instance = this;
    }

    @Override
    protected void handleOnDestroy() {
        if (instance == this) instance = null;
    }

    /** Se tocó un aviso: la app abre su enlace (ahora o cuando termine de cargar). */
    static void deliverOpen(String link, String id) {
        JSObject data = new JSObject();
        data.put("link", link == null ? "" : link);
        data.put("id", id == null ? "" : id);
        synchronized (AvisosPlugin.class) {
            pendingOpen = data;
        }
        AvisosPlugin plugin = instance;
        if (plugin != null) plugin.notifyListeners("open", data);
    }

    // ---------- Almacenamiento de la sesión ----------

    @PluginMethod
    public void getItem(PluginCall call) {
        JSObject result = new JSObject();
        String value = AvisosStore.getItem(getContext(), call.getString("key", ""));
        result.put("value", value == null ? JSONObject.NULL : value);
        call.resolve(result);
    }

    @PluginMethod
    public void setItem(PluginCall call) {
        String key = call.getString("key");
        String value = call.getString("value");
        if (key == null || value == null) {
            call.reject("Faltan datos.");
            return;
        }
        AvisosStore.setItem(getContext(), key, value);
        call.resolve();
    }

    @PluginMethod
    public void removeItem(PluginCall call) {
        AvisosStore.removeItem(getContext(), call.getString("key", ""));
        call.resolve();
    }

    // ---------- Avisos ----------

    @PluginMethod
    public void configure(PluginCall call) {
        String url = call.getString("url");
        String key = call.getString("key");
        String storageKey = call.getString("storageKey");
        if (url == null || key == null || storageKey == null) {
            call.reject("Faltan datos.");
            return;
        }
        AvisosStore.put(getContext(), AvisosStore.SUPABASE_URL, url.replaceAll("/+$", ""));
        AvisosStore.put(getContext(), AvisosStore.SUPABASE_KEY, key);
        AvisosStore.put(getContext(), AvisosStore.STORAGE_KEY, storageKey);
        // Si ya estaban activos, se asegura que el revisor siga programado (por ejemplo, tras actualizar la app).
        if (AvisosStore.isEnabled(getContext())) AvisosWorker.schedule(getContext());
        call.resolve();
    }

    @PluginMethod
    public void status(PluginCall call) {
        JSObject result = new JSObject();
        result.put("enabled", AvisosStore.isEnabled(getContext()));
        result.put("permission", permissionText());
        call.resolve(result);
    }

    @PluginMethod
    public void enable(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "afterPermission");
            return;
        }
        finishEnable(call);
    }

    @PermissionCallback
    private void afterPermission(PluginCall call) {
        if (getPermissionState("notifications") != PermissionState.GRANTED) {
            JSObject result = new JSObject();
            result.put("result", "denied");
            call.resolve(result);
            return;
        }
        finishEnable(call);
    }

    private void finishEnable(PluginCall call) {
        JSObject result = new JSObject();
        if (!AvisosWorker.canNotify(getContext())) {
            result.put("result", "denied");
            call.resolve(result);
            return;
        }
        // Solo se avisa de lo que llegue desde ahora (no de notificaciones viejas).
        if (AvisosStore.get(getContext(), AvisosStore.LAST_SEEN) == null) {
            AvisosStore.put(getContext(), AvisosStore.LAST_SEEN, nowIso());
        }
        AvisosStore.setEnabled(getContext(), true);
        AvisosWorker.ensureChannel(getContext());
        AvisosWorker.schedule(getContext());
        result.put("result", "ok");
        call.resolve(result);
    }

    @PluginMethod
    public void disable(PluginCall call) {
        AvisosStore.setEnabled(getContext(), false);
        AvisosWorker.cancel(getContext());
        call.resolve();
    }

    /** La app ya mostró las notificaciones hasta esta fecha: el revisor no las repite. */
    @PluginMethod
    public void setLastSeen(PluginCall call) {
        String at = call.getString("at");
        if (at != null) {
            String current = AvisosStore.get(getContext(), AvisosStore.LAST_SEEN);
            if (current == null || at.compareTo(current) > 0) AvisosStore.put(getContext(), AvisosStore.LAST_SEEN, at);
        }
        call.resolve();
    }

    /** Revisa ahora mismo (sin esperar los 15 minutos). */
    @PluginMethod
    public void checkNow(PluginCall call) {
        AvisosWorker.runNow(getContext());
        call.resolve();
    }

    /** Muestra un aviso de ejemplo para comprobar que el teléfono los deja ver. */
    @PluginMethod
    public void test(PluginCall call) {
        if (!AvisosWorker.canNotify(getContext())) {
            call.reject("El teléfono no permite los avisos de ConectaRD. Actívalos en Ajustes del teléfono > Notificaciones.");
            return;
        }
        AvisosWorker.ensureChannel(getContext());
        try {
            JSONObject row = new JSONObject();
            row.put("id", "prueba-" + System.currentTimeMillis());
            row.put("title", call.getString("title", "Así te avisaremos"));
            row.put("body", call.getString("body", "Cuando cambie el estado de tus reportes verás un aviso como este, aunque ConectaRD esté cerrada."));
            row.put("link", "/notificaciones");
            AvisosWorker.post(getContext(), row);
            call.resolve();
        } catch (Exception error) {
            call.reject("No se pudo mostrar el aviso de prueba.");
        }
    }

    @PluginMethod
    public void consumeOpen(PluginCall call) {
        JSObject result = new JSObject();
        synchronized (AvisosPlugin.class) {
            if (pendingOpen != null) {
                result.put("link", pendingOpen.getString("link"));
                result.put("id", pendingOpen.getString("id"));
                pendingOpen = null;
            }
        }
        call.resolve(result);
    }

    private static String nowIso() {
        SimpleDateFormat format = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        format.setTimeZone(TimeZone.getTimeZone("UTC"));
        return format.format(new Date());
    }

    private String permissionText() {
        if (!AvisosWorker.canNotify(getContext())) {
            if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") == PermissionState.PROMPT) return "prompt";
            return "denied";
        }
        return "granted";
    }
}
