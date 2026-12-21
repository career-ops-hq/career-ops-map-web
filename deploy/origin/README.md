# /map en un único origen público

La entrega para el dominio público sirve el mapa y las búsquedas desde un contenedor. Construye la imagen pública con estos pasos. La imagen de la vista protegida depende de la sesión de Vercel y excluye producción.

Esta variante sirve el HTML, la API y los recursos de una sola edición. Requiere que ambas variables de origen sean `https://career-ops.org` al preparar y al arrancar. Se usa `prepare-map.mjs` y el comando propio del contenedor, sin ejecutar `publish.mjs`. Su comprobación de orígenes distintos sigue vigente para la vía estática. Las peticiones de datos omiten cookies y referencia. No se necesita sesión de Vercel en la web pública. No hay cabecera CORS para abrir la API a otro origen.

El [atlas de ciudades y tiempos de viaje](ATLAS.md) usa un host estático independiente. El navegador solicita allí las calles y la geometría de rutas. El contenedor recibe solo los índices y la tabla de tiempos. Consulta esa guía para construirlos, verificar los créditos y publicar el directorio de datos antes de compilar la aplicación.

## Estrellas del proyecto

El contenedor del dominio `https://career-ops.org` activa `MAP_LIVE_STARS=1` en la imagen. El [lector](../../project-stars.mjs) consulta la portada pública del proyecto en segundo plano, como máximo una vez por hora y proceso activo. Lee solo el contador `GitHub stars` del objeto JSON-LD `SoftwareSourceCode` que identifica el repositorio principal. Emplea el mismo truncado a una decimal que la web. No necesita tokens, llamadas a GitHub desde el navegador ni un almacén adicional.

Al arrancar se usa la última cifra revisada en el atributo `data-stars` de la [plantilla](../../public/index.html). La portada, los enlaces de búsqueda y las páginas de empresa incorporan el dato disponible. Si cambia, se renuevan juntos los bytes y el ETag del documento. Durante el primer arranque, una petición existente a `/map-country.json` puede actualizar la pestaña mediante `X-Map-Stars`. La cifra se comparte entre cabecera, etiqueta accesible y cierre. No afecta al orden de las ofertas ni a la caché del catálogo.

Una caída de la web, un JSON inválido, una respuesta de más de 512 KiB, un mínimo antiguo o un tiempo de respuesta superior a 2,5 s conservan el valor anterior. La cifra puede diferir temporalmente de la mostrada en GitHub por las cachés. Comprueba el dato de reserva al preparar una entrega. Ejecuta `node --test test/project-stars.test.mjs` para comprobar los errores, las visitas simultáneas y las actualizaciones. El verificador local desactiva la lectura de red. En un contenedor activo, una segunda consulta a `/map-country.json` tras cargar la portada debe mostrar la cabecera de estrellas si la fuente ha respondido.

## Enrutamiento de la web

Genera un fragmento local con `node deploy/origin/routes.mjs https://ORIGEN-DEL-CONTENEDOR`, sustituyendo el destino por el host HTTPS de transporte en minúsculas. Usa el nombre al que el proxy puede llegar y que el servidor reconoce, nunca el propio dominio de la web. Integra solo esas rutas antes de las reglas generales. El navegador, los canónicos y las tarjetas siguen usando career-ops.org. Mantén intactos los parámetros de consulta. No redirijas al usuario al destino interno.

| Ruta | Respuesta y caché |
|---|---|
| `/map`, `/map/companies`, `/map/company/:slug`, `/map-sitemap.xml` | `s-maxage=300`, revalidación en segundo plano de 60 s y `CDN-Cache-Control` explícito. Solo portada, directorio y empresas aprobadas se anuncian como indexables |
| `/map/:role/:area` | Cada búsqueda genera metadatos de su URL. HTML `no-store`, `noindex` |
| `/map/:role/:area/preview.png`, `/map/:role/:area/story.png` | 1200 × 630 y 1080 × 1920. Las búsquedas versionadas y las imágenes de empresa con la versión exacta anunciada por la página usan `s-maxage=604800`. En el resto, `s-maxage=300` |
| `/map-assets/:file` y `/map-icons/:file` | Recursos con huella de contenido por un año, incluidas las fuentes, geografía, JS y CSS. Iconos con `s-maxage=604800` |
| `/map-assets/*-map-ambient-loop.webm` y `.m4a` | Caché privada del navegador por un año para la URL con huella. Las cachés compartidas reciben `no-store` en cada salto |
| `/map-version.json` | Base fija con `max-age=120, s-maxage=300`. Con suplemento compartido usa `max-age=0, s-maxage=30` y rutas de los índices |
| `/map-country.json` | `private, no-store`. Solo usa el país del proxy de confianza para una sugerencia. Devuelve `{}` si falta o no hay datos |
| `/api/map`, `/api/related`, `/api/places` | Sin caché de reescritura. Las consultas libres y el autocompletado llevan `no-store`. Las relacionadas son privadas durante 600 s. Solo los ejemplos preparados admiten caché HTTP pública |

El fragmento cubre las páginas e imágenes con `/map/:path*`. No hay comodín para `/api`. No hace falta reenviar `/api/land`, `/audio`, `/flags.png`, `/map-visual`, `/map-companies` ni archivos de desarrollo. Incorpora el sitemap del mapa al índice de la web sin sustituir el general.

En las [reescrituras externas de Vercel](https://vercel.com/docs/routing/rewrites), el generador envía `x-vercel-enable-rewrite-caching: 1` únicamente en rutas reutilizables para hacer explícita la [política del origen](https://vercel.com/docs/caching/cache-control-headers). La primera petición en cada caché puede llegar al servidor. Elimina etiquetas antiguas al cambiar de versión y verifica dos GET seguidos de la misma URL en el mismo punto de presencia. Comprueba los indicadores de caché y que el segundo GET no llegue al contenedor. Nunca fuerces caché pública sobre errores, filtros libres o país.

El servidor valida la huella de los recursos contra el inventario de la edición antes de autorizar su caché. La portada, la versión, el directorio, el sitemap, los recursos con huella, las fichas de empresa y sus imágenes admiten `If-None-Match` en GET y HEAD. El validador débil permite responder `304` entre distintas codificaciones del mismo contenido. El audio mantiene su tratamiento de rangos separado. El contenedor guarda como máximo 32 fichas y 4 MiB de HTML por proceso. El contenido depende de la empresa y la edición fijadas, nunca de la consulta del visitante.

### Ofertas aportadas por la comunidad

El contenedor arranca mediante `community-origin.mjs`. Sin `MAP_COMMUNITY_CHANNEL` conserva la edición fija. Para probar una edición compartida, sigue la [guía del publicador y las réplicas](../../intake/SHARED.md). El contenedor público recibe la clave de verificación, el canal y el acceso al almacén privado exclusivo de entregas. La bandeja de sugerencias, los recibos, la clave de firma, el registro y las credenciales de contribuciones permanecen fuera del contenedor. La ruta `/api/v1/companies` corresponde al sitio principal.

Antes de habilitar el canal, verifica dos réplicas, una pestaña abierta, búsquedas nuevas, una ficha con su marca y el cambio al catálogo siguiente. Comprueba el consumo al calentar dos procesos y repite la medición de caché en el dominio final. Las pestañas renuevan los índices al iniciar una búsqueda. La detección de novedades depende del tráfico y la caché. El ensayo local acorta el intervalo entre comprobaciones.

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
# Con atlas, exporta MAP_ATLAS_DIR y MAP_ATLAS_ORIGIN antes de este paso.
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
export MAP_BUNDLE_FILE="$PWD/map-bundle.sqlite" MAP_CACHE_DIR="$work/cache"
if [ -n "${MAP_ATLAS_DIR:-}" ]; then export MAP_ATLAS_DIR="$PWD/data/atlas"; fi
node "$root/deploy/origin/check.mjs"
MAP_CHECK_COUNTS=0 node "$root/deploy/origin/check.mjs"
```

Compara los campos `sha256`, `bytes`, `site` y `edition` de `pack.json` con los del último paquete comprobado. Si coinciden y la configuración externa y la imagen base siguen vigentes, puedes reutilizarlo. La huella cubre las rutas y los contenidos de la entrega local. Las variables de Vercel y la imagen resuelta desde `node:26-slim` quedan fuera de esa comparación. El empaquetador normaliza las fechas en copias temporales y separa el catálogo del código en las [capas de Docker](https://docs.docker.com/build/cache/optimize/). La reutilización real depende de la caché del constructor.

El directorio temporal contiene índices privados. Solo `upload` es el contexto para el constructor del contenedor. No lo sirvas como estático ni lo subas a Git. El Dockerfile fija los dos orígenes, edición, paquete, descargas desactivadas y el modo explícito `--public-container`. No comparte imagen ni banderas de la vista privada. El control de `VERCEL_ENV` rechaza valores de vista previa. El proceso normal de desarrollo continúa en loopback.

El servidor acepta el dominio canónico y los hosts exactos de `MAP_CONTAINER_HOST`, `VERCEL_URL` y `VERCEL_PROJECT_PRODUCTION_URL`. Configura `MAP_CONTAINER_HOST` con el nombre de transporte sin esquema si el proxy cambia Host. No añadas un comodín. El origen se fija en la compilación.

Activa `MAP_TRUST_VERCEL=1` exclusivamente si la entrada pasa por Vercel y la plataforma reemplaza sus [cabeceras de cliente](https://vercel.com/docs/headers/request-headers). Verifica con dos países y dos clientes que `x-vercel-ip-country` y `x-vercel-forwarded-for` reflejan al visitante y no al salto intermedio. Sin esa garantía, el mapa omite la sugerencia y limita por IP del socket. Un proxy compartido puede agotar esa cuota. No registres consultas, cookies ni IP en claro.

## Comprobaciones antes de cambiar tráfico

Prueba la versión, el primer resultado y los enlaces originales. Verifica audio con Range, fuente de cada PNG social, país sin caché, límites, canónicos, sitemap y `X-Robots-Tag` tanto en el contenedor como en la URL de la web. Las reglas generales de la web pueden añadir otras cabeceras. Mantén las rutas anteriores disponibles hasta completar esta revisión. Para volver atrás restaura juntas las reglas y la entrega anterior y retira de la caché sus documentos por etiqueta. Conserva los recursos por huella mientras puedan existir pestañas de la versión anterior.

La comprobación local sirve por HTTP en un puerto efímero de loopback y se cierra al terminar. No verifica el despliegue Linux, la red de Vercel, la procedencia real del país o los aciertos de caché del CDN.

Si la edición se conserva, revisa la [compatibilidad con pestañas anteriores](TRANSITION.md) antes de empaquetar. Para comprobar el atlas desde fuera del contenedor ejecuta [verify-atlas.mjs](verify-atlas.mjs) como indica la [guía del atlas](ATLAS.md).

## Entrega estática opcional de la aplicación

El contenedor sigue sirviendo el sitio completo por defecto. Para probar una segunda entrega en la CDN con la misma edición, vuelve a la raíz del repositorio y conserva las variables de preparación. Sustituye los dos hosts de transporte de ejemplo. Ninguno debe ser el dominio público.

```sh
umask 077
export MAP_PUBLIC_CONTAINER=1
node deploy/origin/static.mjs https://origen.example.org > .qa/one/static.json
node deploy/origin/routes.mjs https://origen.example.org https://archivos.example.org > .qa/one/routes.json
```

Ambos comandos trabajan en local. El campo `root` de `static.json` apunta a un directorio temporal con [Build Output v3](https://vercel.com/docs/build-output-api/configuration). Solo su `.vercel/output` se destina a la entrega estática. Se comprueba cada huella y se exportan únicamente los recursos admitidos y el HTML canónico de las empresas indexables. Se excluyen audio, índices del buscador, bases de datos, claves e informes. El límite local de 14 900 archivos y 990 MB deja margen antes de [los límites de despliegue](https://vercel.com/docs/limits). Si se supera, conserva la ruta de contenedor hasta revisar la estrategia de entrega.

1. Prepara ambos paquetes con el mismo `MAP_BUNDLE_FILE`. Conserva también en el inventario los archivos con huella que necesitan las pestañas de la versión anterior. Comprueba los enlaces antiguos antes de cambiar el tráfico.
2. En un entorno de prueba, publica la salida estática en un transporte HTTPS del mismo equipo. Revisa las dos reescrituras específicas antes de las generales de la web. Asegúrate de que el destino de respaldo apunta al contenedor. Los archivos ausentes, las redirecciones y las fichas directas con `noindex` conservan su tratamiento en el origen. Las consultas, los formularios, el país sugerido, las imágenes sociales y el audio siguen llegando al contenedor.
3. Comprueba GET, HEAD, el tipo MIME del HTML sin extensión, canónicos, CSP, robots, la caché en ambos saltos y Range en la música. Incluye una ficha indexable, una directa, una redirigida y un archivo inexistente. Compara los bytes con el contenedor. Haz una búsqueda y abre una oferta y la lista de guardadas en móvil y escritorio.
4. Si cambia el contenido, aumentan los errores o empeora la latencia, vuelve a generar las reglas con un solo destino y restaura la entrega anterior. Invalida los documentos de la versión afectada. Mantén las URL con huella y la política de privacidad de las búsquedas.

## Medir el resultado sin descargar registros individuales

Usa una sesión de la CLI de Vercel con acceso de lectura a métricas y, para `--billing`, al consumo. Escoge un intervalo UTC que permanezca dentro de la retención del equipo. El siguiente ejemplo usa dos medianoches de Los Ángeles en horario de invierno.

```sh
umask 077
mkdir -p .qa/one
node deploy/origin/measure.mjs --scope mi-equipo --project mi-origen \
  --website mi-web --host example.org --billing \
  --since 2026-12-16T08:00:00Z --until 2026-12-17T08:00:00Z > .qa/one/consumo.json
```

- `production` cuenta invocaciones del origen. `searches` incluye peticiones de vista previa y otras llamadas a `/api/map`. Las familias de rutas indican volumen, sin comprobar cada archivo contra una edición. `searchP95ms` mide ejecución en el servidor, fuera del tiempo de red y de dibujo.
- `--website` y `--host` juntos añaden vistas de la ruta exacta `/map`. El recuento de visitantes solo se solicita dentro del mismo día UTC y depende de la cobertura de Analytics. El informe nunca descarga identificadores, direcciones IP, cabeceras ni textos de búsquedas.
- `--cdn otro-proyecto` incorpora las peticiones y transferencias del segundo transporte. Suma el coste de ambos proyectos al evaluar un cambio. Revisa por separado en la web cualquier variación de tráfico por las reescrituras.
- `--billing` requiere días de facturación completos de Los Ángeles. Muestra consumo del proyecto en USD antes de aplicar los créditos del equipo, incluidas las compilaciones. `originAllEnvironments` agrega los datos de ejecución de ese mismo proyecto. La suma de la duración de las invocaciones y los GB·h de memoria facturada describen magnitudes distintas. Para el coste usa la partida `Fluid Provisioned Memory` del consumo. Consulta [Fluid compute](https://vercel.com/docs/functions/usage-and-pricing) y el [escalado de contenedores](https://vercel.com/docs/functions/runtimes/container).
- Un resultado ausente o un periodo incompleto no equivale a cero. La información de facturación puede llegar con retraso. Guarda los resultados en privado y vuelve a comprobarlos tras el cierre del periodo.

Compara días con tráfico y actividad de rastreadores similares. Revisa GB·h, CPU, transferencia, compilaciones, 429, 5xx y p95 junto a las pruebas de navegación. Una bajada de invocaciones no implica el mismo porcentaje de ahorro.
