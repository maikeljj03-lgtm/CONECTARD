package com.conectard.app;

import android.content.Intent;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;
import java.io.File;

public class MainActivity extends BridgeActivity {
    private static volatile boolean visible = false;

    /** ¿La app está a la vista? (entonces los avisos se ven en la campanita y no hace falta uno del sistema) */
    static boolean isVisible() {
        return visible;
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // La app instalada no usa service worker (solo la versión web). Si una versión anterior
        // registró uno, seguiría mostrando la app vieja aunque se instale un APK nuevo.
        // Se borra antes de abrir el WebView; la sesión y los datos guardados no se tocan.
        deleteRecursively(new File(getDir("webview", MODE_PRIVATE), "Default/Service Worker"));
        registerPlugin(AvisosPlugin.class);
        registerPlugin(SistemaPlugin.class);
        super.onCreate(savedInstanceState);
        openFromNotice(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        openFromNotice(intent);
    }

    @Override
    public void onResume() {
        super.onResume();
        visible = true;
    }

    @Override
    public void onPause() {
        visible = false;
        super.onPause();
    }

    /** Se abrió la app tocando un aviso: se le pasa el enlace a la app. */
    private void openFromNotice(Intent intent) {
        if (intent == null || !intent.hasExtra(AvisosWorker.EXTRA_ID)) return;
        AvisosPlugin.deliverOpen(intent.getStringExtra(AvisosWorker.EXTRA_LINK), intent.getStringExtra(AvisosWorker.EXTRA_ID));
        intent.removeExtra(AvisosWorker.EXTRA_ID);
    }

    private static void deleteRecursively(File file) {
        if (!file.exists()) return;
        File[] children = file.listFiles();
        if (children != null) {
            for (File child : children) deleteRecursively(child);
        }
        //noinspection ResultOfMethodCallIgnored
        file.delete();
    }
}
