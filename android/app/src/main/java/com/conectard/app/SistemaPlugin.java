package com.conectard.app;

import android.graphics.Color;
import android.os.Build;
import android.view.Window;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Colores de las barras del sistema (arriba la hora y la batería, abajo la navegación) según el
 * tema de la app. En Android 15+ la app ya no puede pintar la barra directamente: se pinta el
 * fondo de la ventana que queda detrás y se cambian los íconos a claros u oscuros.
 */
@CapacitorPlugin(name = "ConectaSistema")
public class SistemaPlugin extends Plugin {

    @PluginMethod
    public void setTheme(PluginCall call) {
        boolean dark = Boolean.TRUE.equals(call.getBoolean("dark", false));
        int color;
        try {
            color = Color.parseColor(call.getString("color", dark ? "#0E191B" : "#FBFAF7"));
        } catch (IllegalArgumentException error) {
            call.reject("Color no válido.");
            return;
        }
        getActivity().runOnUiThread(() -> {
            Window window = getActivity().getWindow();
            window.getDecorView().setBackgroundColor(color);
            if (Build.VERSION.SDK_INT < 35) {
                setLegacyBarColors(window, color);
            }
            WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, window.getDecorView());
            controller.setAppearanceLightStatusBars(!dark);
            controller.setAppearanceLightNavigationBars(!dark);
            call.resolve();
        });
    }

    @SuppressWarnings("deprecation")
    private static void setLegacyBarColors(Window window, int color) {
        window.setStatusBarColor(color);
        window.setNavigationBarColor(color);
    }
}
