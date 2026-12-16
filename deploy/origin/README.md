# /map en un único origen público

La entrega para el dominio público sirve el mapa y las búsquedas desde un contenedor. Construye la imagen pública con estos pasos. La imagen de la vista protegida depende de la sesión de Vercel y excluye producción.

Esta variante sirve el HTML, la API y los recursos de una sola edición. Requiere que ambas variables de origen sean `https://career-ops.org` al preparar y al arrancar. Se usa `prepare-map.mjs` y el comando propio del contenedor, sin ejecutar `publish.mjs`. Su comprobación de orígenes distintos sigue vigente para la vía estática. Las peticiones de datos omiten cookies y referencia. No se necesita sesión de Vercel en la web pública. No hay cabecera CORS para abrir la API a otro origen.

## Enrutamiento de la web

Genera un fragmento local con `node deploy/origin/routes.mjs https://ORIGEN-DEL-CONTENEDOR`, sustituyendo el destino por el host HTTPS de transporte en minúsculas. Usa el nombre al que el proxy puede llegar y que el servidor reconoce, nunca el propio dominio de la web. Integra solo esas rutas antes de las reglas generales. El navegador, los canónicos y las tarjetas siguen usando career-ops.org. Mantén intactos los parámetros de consulta. No redirijas al usuario al destino interno.

| Ruta | Respuesta y caché |
|---|---|
| `/map`, `/map/companies`, `/map/company/:slug`, `/map-sitemap.xml` | `s-maxage=300`, revalidación en segundo plano de 60 s y `CDN-Cache-Control` explícito. Solo portada, directorio y empresas aprobadas se anuncian como indexables |
| `/map/:role/:area` | Cada búsqueda genera metadatos de su URL. HTML `no-store`, `noindex` |
| `/map/:role/:area/preview.png`, `/map/:role/:area/story.png` | 1200 × 630 y 1080 × 1920. Si la búsqueda lleva versión, `s-maxage=604800`. Sin versión y en las imágenes de empresa, `s-maxage=300` |
| `/map-assets/:file` y `/map-icons/:file` | Recursos con huella de contenido por un año, incluidas las fuentes, geografía, JS y CSS. Iconos con `s-maxage=604800` |
| `/map-assets/*-map-ambient-loop.webm` y `.m4a` | Caché privada del navegador por un año para la URL con huella. Las cachés compartidas reciben `no-store` en cada salto |
| `/map-version.json` | `max-age=120, s-maxage=300` |
| `/map-country.json` | `private, no-store`. Solo usa el país del proxy de confianza para una sugerencia. Devuelve `{}` si falta o no hay datos |
| `/api/map`, `/api/related`, `/api/places` | Sin caché de reescritura. Las consultas libres y el autocompletado llevan `no-store`. Las relacionadas son privadas durante 600 s. Solo los ejemplos preparados admiten caché HTTP pública |

El fragmento cubre las páginas e imágenes con `/map/:path*`. No hay comodín para `/api`. No hace falta reenviar `/api/land`, `/audio`, `/flags.png`, `/map-visual`, `/map-companies` ni archivos de desarrollo. Incorpora el sitemap del mapa al índice de la web sin sustituir el general.

Una [reescritura externa de Vercel](https://vercel.com/docs/routing/rewrites) necesita `x-vercel-enable-rewrite-caching: 1` en la web para aprovechar la [política del origen](https://vercel.com/docs/caching/cache-control-headers). El generador lo limita a las rutas reutilizables. La primera petición en cada caché puede llegar al servidor. Elimina etiquetas antiguas al cambiar de versión y verifica dos GET seguidos de la misma URL en el mismo punto de presencia. Comprueba los indicadores de caché y que el segundo GET no llegue al contenedor. Nunca fuerces caché pública sobre errores, filtros libres o país.

### Verificar la música a través del dominio público

Excluye el WebM y el M4A de la regla de caché de reescritura. Una caché intermedia puede guardar la primera respuesta parcial (206) y servir el mismo fragmento al pedir otra parte o el archivo completo. El reproductor del navegador necesita leer intervalos distintos. `routes.mjs` incluye la excepción y conserva la caché compartida para los demás recursos.

Después del despliegue ejecuta `node deploy/origin/verify-audio.mjs https://career-ops.org` con el dominio que recibe el visitante. La prueba descarga cada grabación completa, comprueba su huella, pide un fragmento del principio, otro del centro y otro del final, y vuelve a comprobar el archivo completo. Si hay una respuesta parcial antigua, revisa las reglas en cada salto, invalida las dos URL afectadas y repite la prueba con las mismas URL. La música es opcional en la demo pública. Esta comprobación se aplica solo a las instalaciones con las dos grabaciones.

## Preparación privada

El formulario de empresas usa `POST /api/v1/companies` en la web principal. Conserva esa ruta en la web al instalar el fragmento de reescrituras. Cuando el mapa se sirve directamente en el Mac, [preview-companies.mjs](../../preview-companies.mjs) lleva al mismo registro la dirección pública que la persona decide enviar. Pegar un enlace permite revisarlo. Pulsar «Share this link» puede guardar una propuesta real. Una prueba automática debe interceptar el envío o usar los casos de [test/preview-companies.test.mjs](../../test/preview-companies.test.mjs).

El [informe privado de demanda](../../MEDICION-MAPA.md) se activa al arrancar con `MAP_DEMAND_STORAGE=blob`, `MAP_DEMAND_PUBLIC_KEY` y `BLOB_READ_WRITE_TOKEN` de un almacén privado. No incluyas estas variables en la imagen. La clave privada y los informes se quedan en el equipo del propietario. La prueba de la imagen usa una clave efímera y un destino temporal. Repite con `MAP_CHECK_COUNTS=0` para probar el modo desactivado.

Conserva las peticiones POST de formulario a `/api/map` y `/api/places`, incluidas las cabeceras `Origin`, `Content-Type`, `DNT` y `Sec-GPC`. No caches POST. Las lecturas GET siguen disponibles. La UI utiliza el mismo transporte para búsquedas con y sin recuentos. El servicio no expone rutas para leer informes ni para enviar eventos.

Desde la raíz con Node 26, dependencias instaladas, zstd y una copia verificada de datos, ejecuta en una sesión de shell limpia.

```sh
set -eu
mkdir -p .qa/one/cache
export MAP_CACHE_DIR="$PWD/.qa/one/cache" MAP_LOGO_LIMIT=0
export MAP_SITE_ORIGIN=https://career-ops.org MAP_API_ORIGIN=https://career-ops.org
# Pin an existing reviewed edition before running this example.
: "${MAP_EDITION:?Select a local edition id first}"
export MAP_EDITION
node prepare-map.mjs > .qa/one/bundle.json
MAP_BUNDLE_FILE=$(node -p "require('./.qa/one/bundle.json').file")
export MAP_BUNDLE_FILE
node deploy/origin/check.mjs
node deploy/origin/stage.mjs > .qa/one/pack.json
stage=$(node -p "require('./.qa/one/pack.json').stage")
work=$(dirname "$stage")/check
root=$PWD
mkdir "$work"
cp -R "$stage/app" "$work/app"
cd "$stage/parts"
shasum -a 256 -c SHA256SUMS
cat data.tar.zst.* | zstd -qd -c | tar -xf - -C "$work/app"
cd "$work/app"
npm ci --omit=dev --ignore-scripts --no-audit --no-fund
MAP_BUNDLE_FILE="$PWD/map-bundle.sqlite" MAP_CACHE_DIR="$work/cache" node "$root/deploy/origin/check.mjs"
```

El directorio temporal contiene índices privados. Solo `upload` es el contexto para el constructor del contenedor. No lo sirvas como estático ni lo subas a Git. El Dockerfile fija los dos orígenes, edición, paquete, descargas desactivadas y el modo explícito `--public-container`. No comparte imagen ni banderas de la vista privada. El control de `VERCEL_ENV` rechaza valores de vista previa. El proceso normal de desarrollo continúa en loopback.

El servidor acepta el dominio canónico y los hosts exactos de `MAP_CONTAINER_HOST`, `VERCEL_URL` y `VERCEL_PROJECT_PRODUCTION_URL`. Configura `MAP_CONTAINER_HOST` con el nombre de transporte sin esquema si el proxy cambia Host. No añadas un comodín. El origen se fija en la compilación.

Activa `MAP_TRUST_VERCEL=1` exclusivamente si la entrada pasa por Vercel y la plataforma reemplaza sus [cabeceras de cliente](https://vercel.com/docs/headers/request-headers). Verifica con dos países y dos clientes que `x-vercel-ip-country` y `x-vercel-forwarded-for` reflejan al visitante y no al salto intermedio. Sin esa garantía, el mapa omite la sugerencia y limita por IP del socket. Un proxy compartido puede agotar esa cuota. No registres consultas, cookies ni IP en claro.

## Comprobaciones antes de cambiar tráfico

Prueba la versión, el primer resultado y los enlaces originales. Verifica audio con Range, fuente de cada PNG social, país sin caché, límites, canónicos, sitemap y `X-Robots-Tag` tanto en el contenedor como en la URL de la web. Las reglas generales de la web pueden añadir otras cabeceras. Mantén las rutas anteriores disponibles hasta completar esta revisión. Para volver atrás restaura juntas las reglas y la entrega anterior y retira de la caché sus documentos por etiqueta. Conserva los recursos por huella mientras puedan existir pestañas de la versión anterior.

La comprobación local sirve por HTTP en un puerto efímero de loopback y se cierra al terminar. No verifica el despliegue Linux, la red de Vercel, la procedencia real del país o los aciertos de caché del CDN.
