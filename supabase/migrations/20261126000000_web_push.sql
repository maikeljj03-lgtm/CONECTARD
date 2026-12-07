-- RF-34 (versión anterior): reemplazada por 20261206010000_web_push.sql.
-- Ambas creaban la tabla push_subscriptions con formas distintas y cada una su propio disparador,
-- lo que hacía chocar la configuración y podía enviar cada aviso dos veces. Se dejó un solo sistema
-- (función send-push, probado de punta a punta). Esa migración adapta la tabla si esta versión ya se
-- había aplicado y quita el disparador anterior (notifications_web_push).
select 1;
