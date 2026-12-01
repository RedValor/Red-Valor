# Red Valor — Aplicación de cobranza

Aplicación web multiusuario de **Red Valor S.A. de C.V.** Una sola aplicación con
inicio de sesión: cada asesor entra con su usuario y contraseña y solo ve su(s)
cartera(s); la cuenta maestra (Víctor) ve todas las carteras, el Resumen general
y la administración de usuarios.

Incluye todo lo que hacía el dashboard anterior: registro de pagos (con botón
«Cuota completa»), marcas de no pago («No dio pago» / «Desembolsó de nuevo» con
registro del nuevo crédito al 44% fijo a 8 cuotas), cierre del día por cartera,
panel y PDF de «Corte del día», PDF de desembolsos, recibo de pago en texto y
PDF (sin mencionar la cartera), estado de cuenta por cliente, hoja «Resumen del
día» por cartera (PDF y texto) y «Resumen general» solo para la cuenta maestra,
con capital e interés por recaudar, porcentaje cobrado, mora (solo «No dio
pago») y la conciliación del día.

La interfaz es interactiva para los asesores: barra de avance del día animada
(recaudado contra esperado, con porcentaje grande y mensajes motivadores según
el avance), contadores que suben contando, y registro de pagos sin recargar la
página, con aviso de «¡Pago registrado!» y actualización inmediata de totales y
de la barra. Al llegar al 100% de lo esperado (o al cerrar el día) hay una
pequeña celebración visual. Cada cartera tiene además la sección «Clientes por
semana», explicada abajo, y un «Directorio de clientes» con la dirección, el
WhatsApp y la referencia de cada cliente.

## Usuarios iniciales (contraseñas temporales)

| Usuario  | Contraseña temporal | Rol     | Carteras                    |
|----------|--------------------|---------|-----------------------------|
| `victor` | `victor2026`       | Maestra | Todas + Resumen general + Administración |
| `junior` | `junior2026`       | Asesor  | Junior Miércoles, Junior Viernes |
| `sury`   | `sury2026`         | Asesor  | Sury                        |
| `fani`   | `fani2026`         | Asesor  | Fani                        |
| `jorge`  | `jorge2026`        | Asesor  | Jorge                       |

**Importante:** cada quien debe cambiar su contraseña al entrar por primera vez
(en «Mi contraseña»). La cuenta maestra puede crear y desactivar asesores,
asignar carteras, restablecer contraseñas y crear carteras nuevas desde
«Administración».

## Cómo correrla en local

Requiere Node.js 22 o más nuevo (usa el SQLite integrado de Node).

```bash
npm install
npm run seed     # crea la base de datos con usuarios y datos migrados
npm start        # http://localhost:3000
```

Variables de entorno:

- `PORT` — puerto (por defecto 3000).
- `DB_PATH` — ruta del archivo SQLite (por defecto `data/redvalor.db`).
- `SESSION_SECRET` — secreto para firmar las sesiones. **Pon uno propio en producción.**

## Datos semilla

`seed.json` trae los datos migrados del dashboard anterior al 2026-11-30:
6 carteras (Junior Viernes, Junior Miércoles, Sury, Fani, Jorge y Adriel vacía),
129 clientes con sus saldos y cuotas actuales, y el día 2026-11-30 tal como
quedó: 66 pagos registrados (los de Fani y Junior Miércoles ya aplicados porque
sus días se cerraron; los de Junior Viernes sin aplicar), 2 desembolsos y las
marcas de no pago. También crea la línea base de «Clientes por semana» (corte
inicial de la semana del 2026-11-30). `npm run seed` repite la siembra desde
cero (borra lo que haya), así que en producción solo se corre una vez.

## Despliegue en Render

1. Crea la cuenta en [render.com](https://render.com) (con el correo de Víctor).
2. Sube esta carpeta a un repositorio (GitHub) o usa «New → Blueprint» con el
   `render.yaml` incluido: crea el servicio web (plan Starter, ~$7 USD/mes) y un
   disco persistente de 1 GB montado en `/var/data` para la base de datos
   (~$0.25 USD/mes). La base de datos también puede ir en el propio servicio si
   se usa el plan con disco; sin disco persistente, los datos se borrarían en
   cada despliegue, así que el disco es necesario.
3. En el primer arranque, siembra la base: abre la shell del servicio en Render
   y corre `DB_PATH=/var/data/redvalor.db node seed.js` (una sola vez).
4. Define `SESSION_SECRET` con un valor largo y secreto (el `render.yaml` ya
   pide que Render lo genere).
5. La app queda en una dirección tipo `https://red-valor.onrender.com`, lista
   para abrirse en el celular de cada asesor.

Costo aproximado en Render: ~$7 USD/mes del servicio + ~$0.25 del disco. Si se
prefiere la base de datos administrada de Render (Postgres) habría que adaptar
el código; esta versión usa SQLite en disco, que es lo más simple y barato para
el tamaño de Red Valor.

## Despliegue en un VPS (DigitalOcean, Hetzner, Vultr…)

Con Docker (recomendado):

```bash
# en el servidor, dentro de la carpeta del proyecto:
docker build -t red-valor .
docker volume create red-valor-data
docker run -d --name red-valor -p 3000:3000 \
  -e SESSION_SECRET="un-secreto-largo" \
  -e DB_PATH=/app/data/redvalor.db \
  -v red-valor-data:/app/data \
  --restart unless-stopped red-valor
```

El `Dockerfile` siembra la base automáticamente solo si está vacía
(`seed.js --if-empty`), así que los datos no se borran al reiniciar.

Sin Docker:

```bash
npm install --omit=dev
npm run seed
PORT=3000 SESSION_SECRET="un-secreto-largo" npm start
# y pon un proxy (Nginx/Caddy) con HTTPS delante
```

Para que los asesores entren desde internet hace falta un dominio o la IP del
servidor, y HTTPS (Caddy lo hace automático con un dominio). Un VPS chico de
~$4–6 USD/mes es suficiente.

## Estructura

```
server.js          Arranque (puerto por $PORT)
seed.js            Siembra de usuarios y datos (npm run seed)
seed.json          Datos migrados del dashboard (2026-11-30)
src/db.js          Esquema SQLite
src/auth.js        Contraseñas (scrypt), sesiones y permisos por rol
src/stats.js       Cálculos del día, corte, conciliación, Resumen general y cortes semanales
src/pdf.js         PDFs: recibo, corte, desembolsos, resumen del día y lista de cobranza
src/app.js         Rutas y vistas (HTML servido por Express)
src/util.js        Dinero, fechas y utilidades
public/            style.css, app.js y logo.jpg (logo RV)
Dockerfile         Imagen lista para VPS
render.yaml        Blueprint para Render
data/              Base de datos SQLite (se crea al sembrar)
```

## Directorio de clientes

Cada cartera tiene la sección «Directorio de clientes» (el asesor la ve solo de
su(s) cartera(s); la cuenta maestra la ve de todas). Es una tabla con buscador
por nombre que muestra, por cliente:

- **Nombre** del cliente.
- **Dirección** (`clients.direccion`).
- **WhatsApp**: el teléfono del cliente (`clients.phone`, el mismo que se usa
  para enviar el recibo y el estado de cuenta), con un botón «Abrir WhatsApp»
  que abre el chat de ese número (`https://wa.me/…`; si el número tiene 10
  dígitos se antepone el 52 de México).
- **Referencia**: nombre (`clients.referencia_nombre`) y teléfono
  (`clients.referencia_telefono`) de la persona de referencia.

### Botón «Enviar mensaje por WhatsApp»

Cuando un cliente tiene teléfono registrado, además del botón «Abrir
WhatsApp» aparece el botón **«Enviar mensaje por WhatsApp»** en dos lugares:
en el Directorio de clientes y en la tarjeta del cliente en la vista de la
cartera (donde se registran los pagos). Si el cliente no tiene teléfono, el
botón no aparece. Es solo un enlace `https://wa.me/<número>?text=<mensaje>`:
abre el chat con el recordatorio ya escrito y el asesor lo envía; la
aplicación no manda nada automáticamente. El número usa el mismo criterio de
siempre (10 dígitos → se antepone el 52) y el mensaje es esta plantilla
exacta, con el nombre y la cuota semanal actuales del cliente (sin saldo):

> Buen día, {nombre}. Me comunico de la financiera Red Valor. Le escribo para recordarle amablemente su pago: su cuota semanal es de ${cuota}. Quedamos al pendiente. ¡Que tenga un excelente día!

Los cuatro datos se capturan y corrigen en el formulario de «Editar» de cada
cliente, al que se llega tanto desde la lista de clientes de la cartera (donde
se registran los pagos) como desde el propio directorio, con el botón «Editar»
de cada fila. Si se entra desde el directorio, al guardar (o al eliminar) la
aplicación regresa al directorio mostrando los datos actualizados; si se entra
desde la lista de pagos, regresa a la cartera. Los clientes migrados del
dashboard anterior quedaron con estos campos
vacíos, así que en el directorio se muestran como «Sin registrar» hasta que se
capturen; la aplicación no inventa ningún dato.

## Clientes por semana (cortes semanales)

Cada cartera tiene la sección «Clientes por semana» (el asesor la ve solo de
su(s) cartera(s); la cuenta maestra la ve de todas). Muestra la semana en curso
en vivo y el historial de cortes guardados, con: clientes activos, clientes
nuevos de la semana, clientes que terminaron en la semana y la **diferencia de
activos contra la semana anterior** (▲ verde si aumentó, ▼ rojo si bajó, — si
quedó igual o si aún no hay semana anterior).

Criterio:

- La semana va de **lunes a domingo**.
- El corte de una semana se guarda automáticamente en la tabla
  `weekly_snapshots` al primer acceso (o al cerrar un día) una vez que la
  semana ya terminó; la semana en curso se calcula en vivo, no se guarda.
- **Activos al cierre** = clientes dados de alta a más tardar el domingo de esa
  semana y que no hubieran terminado de pagar a más tardar ese domingo.
- **Nuevos** = clientes cuya fecha de alta (`clients.created_at`) cae en la
  semana. Al dar de alta un cliente, la fecha de alta es el día del registro;
  en la migración del dashboard se tomó la fecha de desembolso como fecha de
  alta. Un redesembolso no cuenta como cliente nuevo (es el mismo cliente).
- **Terminados** = clientes cuyo `termino_day_key` cae en la semana.
- La siembra crea la **línea base**: el corte de la semana del lunes 2026-11-30
  marcado como «Semana inicial» (`es_inicial`), sin diferencia porque no hay
  semana anterior. La diferencia se empieza a mostrar desde la semana siguiente.
- Si un cliente se elimina por completo, desaparece también de los conteos
  reconstruidos de semanas pasadas que aún no tengan corte guardado; los cortes
  ya guardados no cambian.

## Mora por cartera (indicador de la vista de cartera)

Cada cartera muestra un indicador de **mora** en dos lugares: en la tarjeta de
la cartera en el inicio (debajo de la barra de avance) y como tarjeta «Mora»
en la vista de la cartera, junto a Recaudado / Esperado / Desembolsado /
Saldo. El asesor lo ve de su(s) cartera(s) y la cuenta maestra de todas. Se
muestra como «Mora: X% · $Y en mora · N clientes», o «Mora: 0% · Sin mora
hoy» cuando no hay; si la mora es mayor a 0 se destaca en rojo.

Definición (pedida por Víctor, distinta de la del Resumen general):

- **Clientes en mora**: solo los marcados hoy como «No dio pago»
  (`sin_pago`). Los que desembolsaron de nuevo NO cuentan como mora y los que
  quedaron sin registrar tampoco.
- **Monto en mora**: la suma del **saldo total actual** de esos clientes, es
  decir su deuda completa restante (capital + interés), NO solo la cuota del
  día.
- **Porcentaje de mora** = monto en mora ÷ saldo total por recaudar de la
  cartera × 100.

Ojo: esta definición es **distinta** de la mora del «Resumen general», que no
cambió: allá la mora cuenta solo la **cuota del día** de quienes no dieron
pago, contra lo esperado del día. Por eso el mismo día puede dar porcentajes
diferentes en cada lugar (ej. 2026-11-30: Junior Miércoles 2.9% por saldo en
su cartera contra 2.7% por cuota en el Resumen general).

## Tu resumen de ayer (aviso y pantalla para el asesor)

Al día siguiente de que una cartera cierra su día, el asesor asignado recibe
**una** notificación push en la mañana (entre 8:00 y 10:00, hora de
Chihuahua): «Tu resumen de ayer está listo». La marca en `avisos_enviados`
(`resumen-ayer-<cartera>-<día>`) evita duplicados, y solo se pone si el
aviso llegó a por lo menos un celular, igual que el recordatorio de
cobranza.

Al tocar el aviso se abre la pantalla **«Tu resumen de ayer»** de esa
cartera (`/cartera/:id/resumen-ayer`, también enlazada en el menú lateral
del asesor), con los datos del último día cerrado:

- **Clientes en mora**: los del semáforo (1 o más faltas «No dio pago» en
  los últimos 30 días) al cierre de ese día.
- **Mora de tu cartera**: el % de mora con la regla del semáforo (saldo
  completo de los clientes en mora ÷ saldo total por recaudar) y su
  diferencia en **puntos** contra el cierre de la semana anterior (▲ subió
  / ▼ bajó).
- **Clientes activos** y si subieron o bajaron contra la semana anterior.
- **Gráfica de barras** del % de mora de las últimas 5 semanas. Al guardarse
  el corte de cada semana se guarda también su % de mora en la tabla
  `mora_semanal`; las semanas sin corte se calculan al momento.

**Esta pantalla nunca muestra montos en pesos**: ni el saldo total por
recaudar de la cartera ni la mora en dinero; solo conteos y porcentajes,
como pidió Víctor para los asesores. La cuenta maestra no la necesita (ve
el Resumen general) y no se le ofrece en su menú.

## Lista de cobranza imprimible

Cada cartera tiene el apartado **«Lista imprimible»** (menú lateral y botón
en el tablero): la hoja de la cartera como las listas originales, con los
clientes activos **al inicio del día de hoy**, ordenados por pagos por
cobrar, con las columnas #, Cliente, Fecha de desembolso, Pagos por cobrar,
Saldo por pagar y Cuota semanal. Sirve para arrancar la cobranza con la
hoja en la mano.

- Botones **«Descargar PDF»** y **«Compartir por WhatsApp»**, como en los
  demás documentos. El PDF va en **carta horizontal**, con el encabezado de
  banda azul marino y el título «Lista de cobranza» + cartera + día de
  cobranza.
- La **fila de totales** (saldo y cuota de toda la cartera) solo aparece
  para la **cuenta maestra**, en la página y en el PDF. Para los asesores no
  va: ellos no ven el saldo total de la cartera. El saldo y la cuota de cada
  cliente sí van, porque son datos por cliente, como en las hojas
  originales.

## Notas de operación

- Los días se manejan en la zona horaria de Chihuahua (America/Chihuahua).
- Cerrar el día aplica los pagos de esa cartera: baja el saldo y, solo si el
  pago cubre la cuota completa, baja una cuota. Un pago parcial solo baja el
  saldo. Si un cliente llega a saldo cero, pasa a «Ya terminaron».
- La mora del Resumen general solo cuenta a los marcados «No dio pago»; los que
  desembolsaron de nuevo no son mora y los sin registrar tampoco.
