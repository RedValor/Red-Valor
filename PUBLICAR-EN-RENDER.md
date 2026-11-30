# Publicar Red Valor en Render — lista corta para Víctor

Preparado el 2026-11-30. La aplicación ya está construida y probada como prototipo;
solo falta la cuenta del servidor de Víctor. Costo aproximado: ~$7 USD/mes del
servicio + ~$0.25 USD/mes del disco persistente.

## Lo único que tiene que hacer Víctor (10–15 minutos)

1. Crear su cuenta en render.com con su correo.
2. Avisar a Muse que la cuenta ya existe. Muse se encarga del resto de la
   configuración guiada: subir el proyecto, crear el servicio con el
   `render.yaml` que ya trae el proyecto, y sembrar la base de datos una sola vez.
3. Cuando la app abra por primera vez, entrar como cuenta maestra y cambiar las
   contraseñas temporales de todos los usuarios (victor, junior, sury, fani,
   jorge) desde «Mi contraseña» / «Administración». Las contraseñas temporales
   están en el README del proyecto, no en este archivo.
4. Compartir con cada asesor su usuario y su contraseña nueva, y la dirección
   final, que será parecida a: https://red-valor.onrender.com

## Lo que Muse deja listo al publicar

- Servicio web (plan Starter) + disco persistente de 1 GB en /var/data para que
  la base SQLite no se borre en cada despliegue.
- Variable SESSION_SECRET generada por Render.
- Siembra única: `DB_PATH=/var/data/redvalor.db node seed.js`
  (129 clientes, 6 carteras —incluida Adriel vacía—, día 2026-11-30 con
  66 pagos, 2 desembolsos y las marcas de no pago).
- Verificación de entrada con la cuenta maestra y con una cuenta de asesor.

## Ojo antes de publicar

- La cartera Junior Viernes (id 1) quedó con 32 pagos registrados del
  28/11 SIN cerrar en el día 2026-11-30; Fani y Junior Miércoles sí cerraron.
  Conviene cerrar Junior Viernes en el dashboard (o confirmar que se cierra en
  la app ya publicada) para que sus saldos queden aplicados antes de la
  cobranza del viernes 4 de diciembre.
