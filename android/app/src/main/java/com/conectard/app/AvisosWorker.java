package com.conectard.app;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Avisos con la app cerrada (RF-34) sin Firebase: cada ~15 minutos Android despierta este
 * revisor, que pregunta a Supabase por notificaciones nuevas sin leer y las muestra en el teléfono.
 * Usa la misma sesión que la app (guardada en AvisosStore) y la renueva si venció.
 */
public class AvisosWorker extends Worker {
    static final String CHANNEL_ID = "avisos";
    static final String EXTRA_LINK = "conectard_link";
    static final String EXTRA_ID = "conectard_notification_id";
    private static final String PERIODIC = "conectard-avisos";
    private static final String NOW = "conectard-avisos-ahora";
    private static final int TIMEOUT_MS = 15000;
    private static final String GROUP = "conectard-avisos";
    static final String SUMMARY_ID = "resumen";

    public AvisosWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    static void schedule(Context context) {
        Constraints constraints = new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build();
        PeriodicWorkRequest periodic = new PeriodicWorkRequest.Builder(AvisosWorker.class, 15, TimeUnit.MINUTES)
            .setConstraints(constraints)
            .build();
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(PERIODIC, ExistingPeriodicWorkPolicy.KEEP, periodic);
    }

    static void runNow(Context context) {
        Constraints constraints = new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build();
        OneTimeWorkRequest once = new OneTimeWorkRequest.Builder(AvisosWorker.class).setConstraints(constraints).build();
        WorkManager.getInstance(context).enqueueUniqueWork(NOW, ExistingWorkPolicy.REPLACE, once);
    }

    static void cancel(Context context) {
        WorkManager.getInstance(context).cancelUniqueWork(PERIODIC);
        WorkManager.getInstance(context).cancelUniqueWork(NOW);
    }

    @NonNull
    @Override
    public Result doWork() {
        Context context = getApplicationContext();
        try {
            check(context);
        } catch (Exception ignored) {
            // Sin conexión o el servidor no respondió: se intenta en la próxima vuelta.
        }
        return Result.success();
    }

    private void check(Context context) throws Exception {
        if (!AvisosStore.isEnabled(context)) return;
        String baseUrl = AvisosStore.get(context, AvisosStore.SUPABASE_URL);
        String apiKey = AvisosStore.get(context, AvisosStore.SUPABASE_KEY);
        String storageKey = AvisosStore.get(context, AvisosStore.STORAGE_KEY);
        if (baseUrl == null || apiKey == null || storageKey == null) return;
        String accessToken = validAccessToken(context, baseUrl, apiKey, storageKey);
        if (accessToken == null) return; // Sin sesión (cerró sesión) o no se pudo renovar.

        String lastSeen = AvisosStore.get(context, AvisosStore.LAST_SEEN);
        StringBuilder url = new StringBuilder(baseUrl)
            .append("/rest/v1/notifications?select=id,title,body,link,created_at&read_at=is.null&order=created_at.asc&limit=10");
        if (lastSeen != null) url.append("&created_at=gt.").append(URLEncoder.encode(lastSeen, "UTF-8"));
        Response response = request("GET", url.toString(), apiKey, accessToken, null);
        if (response.status != 200) return;
        JSONArray rows = new JSONArray(response.body);
        if (rows.length() == 0) return;

        // Si la app está a la vista, ya se ven en la campanita: solo se marcan como vistas.
        boolean show = !MainActivity.isVisible() && canNotify(context);
        if (show) ensureChannel(context);
        String newest = lastSeen;
        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.getJSONObject(i);
            String createdAt = row.optString("created_at", null);
            if (createdAt != null && (newest == null || createdAt.compareTo(newest) > 0)) newest = createdAt;
            if (show) post(context, row);
        }
        if (show) postSummary(context);
        if (newest != null) AvisosStore.put(context, AvisosStore.LAST_SEEN, newest);
    }

    /** Token de acceso vigente; si venció, lo renueva con el refresh token y guarda la sesión nueva. */
    private String validAccessToken(Context context, String baseUrl, String apiKey, String storageKey) throws Exception {
        String raw = AvisosStore.getItem(context, storageKey);
        if (raw == null) return null;
        JSONObject session = new JSONObject(raw);
        long expiresAt = session.optLong("expires_at", 0);
        long now = System.currentTimeMillis() / 1000;
        if (expiresAt - now > 60) return session.optString("access_token", null);

        String refreshToken = session.optString("refresh_token", null);
        if (refreshToken == null || refreshToken.isEmpty()) return null;
        JSONObject body = new JSONObject().put("refresh_token", refreshToken);
        Response response = request("POST", baseUrl + "/auth/v1/token?grant_type=refresh_token", apiKey, null, body.toString());
        if (response.status != 200) return null;
        JSONObject fresh = new JSONObject(response.body);
        if (!fresh.has("access_token")) return null;
        if (!fresh.has("expires_at") && fresh.has("expires_in")) fresh.put("expires_at", now + fresh.optLong("expires_in"));
        if (!fresh.has("user") && session.has("user")) fresh.put("user", session.get("user"));
        // Si la app renovó la sesión al mismo tiempo, se respeta la suya.
        if (!AvisosStore.replaceItemIfUnchanged(context, storageKey, raw, fresh.toString())) {
            String current = AvisosStore.getItem(context, storageKey);
            return current == null ? null : new JSONObject(current).optString("access_token", null);
        }
        return fresh.optString("access_token", null);
    }

    static boolean canNotify(Context context) {
        if (Build.VERSION.SDK_INT >= 33
            && ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            return false;
        }
        return NotificationManagerCompat.from(context).areNotificationsEnabled();
    }

    static void ensureChannel(Context context) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null || manager.getNotificationChannel(CHANNEL_ID) != null) return;
        NotificationChannel channel = new NotificationChannel(CHANNEL_ID, "Avisos de ConectaRD", NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription("Cambios en tus reportes, comentarios, jornadas y mensajes de la comunidad.");
        manager.createNotificationChannel(channel);
    }

    private static PendingIntent openIntent(Context context, String id, String link) {
        Intent intent = new Intent(context, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        intent.putExtra(EXTRA_LINK, link);
        intent.putExtra(EXTRA_ID, id);
        return PendingIntent.getActivity(context, id.hashCode(), intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /** Agrupa los avisos (si no, Android los agrupa solo y al tocar el grupo no abre nada en especial). */
    private static void postSummary(Context context) {
        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_aviso)
            .setColor(0xFF0F9A8F)
            .setContentTitle("ConectaRD")
            .setContentText("Tienes avisos nuevos")
            .setGroup(GROUP)
            .setGroupSummary(true)
            .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
            .setAutoCancel(true)
            .setContentIntent(openIntent(context, SUMMARY_ID, "/notificaciones"));
        try {
            NotificationManagerCompat.from(context).notify("crd-" + SUMMARY_ID, 1, builder.build());
        } catch (SecurityException ignored) {
            // Se quitó el permiso de notificaciones.
        }
    }

    static void post(Context context, JSONObject row) {
        String id = row.optString("id", String.valueOf(System.currentTimeMillis()));
        String title = row.optString("title", "ConectaRD");
        String body = row.isNull("body") ? "" : row.optString("body", "");
        String link = row.isNull("link") ? "" : row.optString("link", "");

        PendingIntent open = openIntent(context, id, link);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_aviso)
            .setColor(0xFF0F9A8F)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setGroup(GROUP)
            .setAutoCancel(true)
            .setContentIntent(open);
        try {
            NotificationManagerCompat.from(context).notify("crd-" + id, 1, builder.build());
        } catch (SecurityException ignored) {
            // Se quitó el permiso de notificaciones.
        }
    }

    private static final class Response {
        final int status;
        final String body;

        Response(int status, String body) {
            this.status = status;
            this.body = body;
        }
    }

    private static Response request(String method, String url, String apiKey, String accessToken, String body) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        try {
            connection.setRequestMethod(method);
            connection.setConnectTimeout(TIMEOUT_MS);
            connection.setReadTimeout(TIMEOUT_MS);
            connection.setRequestProperty("apikey", apiKey);
            connection.setRequestProperty("Accept", "application/json");
            if (accessToken != null) connection.setRequestProperty("Authorization", "Bearer " + accessToken);
            if (body != null) {
                connection.setDoOutput(true);
                connection.setRequestProperty("Content-Type", "application/json");
                try (OutputStream out = connection.getOutputStream()) {
                    out.write(body.getBytes(StandardCharsets.UTF_8));
                }
            }
            int status = connection.getResponseCode();
            InputStream in = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
            ByteArrayOutputStream buffer = new ByteArrayOutputStream();
            if (in != null) {
                try (InputStream stream = in) {
                    byte[] chunk = new byte[8192];
                    int read;
                    while ((read = stream.read(chunk)) != -1) buffer.write(chunk, 0, read);
                }
            }
            return new Response(status, buffer.toString("UTF-8"));
        } finally {
            connection.disconnect();
        }
    }
}
