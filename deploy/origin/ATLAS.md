# Atlas estático y trayectos del mapa

La aplicación usa el contenedor de [origen único](README.md) para el HTML, la búsqueda y los resultados. El navegador recibe los vectores y las rutas de un host HTTPS de archivos. Se puede cambiar de proveedor conservando el contrato de archivos y cabeceras. En la candidata v17 usamos un proyecto de [Cloudflare Pages](https://developers.cloudflare.com/pages/) sin Functions. Los contadores privados siguen en un almacén independiente.

## Qué necesita cada consulta

1. La portada, el globo y la vista de país no necesitan el atlas de calles. La aplicación entrega el código de dibujo con la misma política de origen que el resto del mapa. El worker carga los datos de la zona al acercarse.
2. El filtro **Distance** une ofertas de ciudades dentro del radio en línea recta. **Drive time** usa una tabla local de tiempos entre centros y la misma deduplicación de ofertas. El servidor comprueba las coordenadas contra el catálogo cargado. No calcula una ruta ni consulta un servicio de mapas durante la búsqueda.
3. El navegador descarga una hoja geográfica y los bloques que contienen las celdas visibles. Para los trayectos pide el bloque de la red de origen y, cuando corresponda, un suplemento. El lector omite credenciales y referente, rechaza redirecciones y verifica la clave de la red antes de dibujar. La zona resulta inferible a partir de los archivos solicitados. El host ve metadatos de conexión, incluida la IP. Los archivos públicos carecen de filtros, identificadores de usuario, ofertas, CV y métricas.
4. Si el host estático falla, los filtros siguen usando el índice de tiempos local. La interfaz mantiene los resultados y permite reintentar el detalle. Si falta la propia tabla de una localidad se ofrece distancia. Un enlace antiguo con un intervalo sin cobertura explica el cambio. Las consultas de recuento en ese caso devuelven 422.
5. Los trayectos muestran posibilidades aproximadas en coche, en intervalos de cinco minutos. Excluyen tráfico en directo, aparcamiento y ferris. Los puntos representan centros urbanos. Dos ofertas en la misma ciudad pueden requerir desplazamientos reales distintos.

## Referencia de la primera entrega

Estas cifras describen una edición concreta. Mide de nuevo al renovarla. El fondo mundial y las rutas tienen coberturas diferentes.

| Medida | Edición de carreteras del 16 de diciembre de 2026 |
| --- | ---: |
| Posiciones de tesela entre z7 y z10 | 1.392.640 |
| Celdas con geometría | 279.333 |
| Hojas de cobertura | 256 |
| Archivos de celdas agrupadas | 8.501 |
| Redes de rutas en 8.158 archivos | 44.337 |
| Orígenes en el archivo geográfico, incluidos los que solo tienen geometría | 25.845 |
| Estimaciones dirigidas entre localidades | 1.779.499 |
| Países y territorios con alguna red o tiempo | 133 |
| Países y territorios con al menos un trayecto de hasta una hora | 121 |
| Orígenes con algún destino a 30, 45 y 60 minutos respectivamente | 23.717 · 25.027 · 25.555 |
| Objetos del inventario de partida | 427.731 |
| Bytes del inventario de partida | 2.700.074.893 |
| Archivos publicados, incluidos manifiesto y exportación de tiempos | 16.917 |
| Bytes publicados, sin las cabeceras ni la página de error | 1.328.847.601 |

Los recuentos de tiempos incluyen los puntos de partida adicionales en España. El [informe de cobertura](../../experiments/terrain/ROLLOUT.md) distingue la tabla de localidades con ofertas y ese suplemento. Los 12 territorios restantes tienen geometría para inspeccionar en **Distance**. Que haya un trayecto en un país no garantiza cobertura en cada municipio ni ofertas para una profesión concreta. El verificador HTTPS recalcula la cobertura con `--times`.

El empaquetado elimina los bloques de celdas duplicados del formato local y agrupa vecinas del mismo zoom. El objetivo de cada archivo de mapa es de 104 KiB comprimidos antes de agrupar. El worker retiene hasta ocho archivos ya descomprimidos con un máximo conjunto de 4 MiB. El navegador puede reutilizar la caché HTTP al volver. El usuario descarga una fracción del inventario según navega.

## Preparación reproducible

Trabaja desde la raíz con Node 26 y los [insumos geográficos revisados](../../experiments/terrain/BUILD.md). Mantén fuera de Git los extractos, los grafos de Valhalla, las bases de datos y los directorios generados. Reserva espacio para el inventario completo, el atlas y el paquete de la web. Usa una carpeta nueva en cada ejecución.

Configura estas entradas con rutas absolutas.

| Variable | Contenido |
| --- | --- |
| `MAP_CONTEXT_DIR` | Carpeta regional con `index.json` y objetos comprobados |
| `MAP_WORLD_DIR` | Extensión mundial generada para ese mismo índice |
| `REGION_TABLES` | Lista completa de ficheros `.drive` de regiones disjuntas en una sola carpeta, separada por `:` en macOS y Linux, con sus carpetas de rutas |
| `MAP_ORIGIN_DRIVES` | Fichero adicional de puntos de partida sin ofertas propias, opcional |
| `MAP_COMMUTE_MENU` | Menú de esos puntos ligado a la versión exacta del catálogo, obligatorio con el fichero adicional |

Ejecuta la preparación fuera de un entorno de producción. Una edición parcial o un delta sin los objetos anteriores no basta para construir un atlas completo. El índice SQLite base se crea a partir de las regiones sin incluir los orígenes suplementarios. Si ya hay un índice verificado de esas mismas regiones, se puede usar su ruta directamente.

```sh
set -eu
umask 077
unset MAP_SITE_ORIGIN MAP_API_ORIGIN MAP_ATLAS_DIR MAP_ATLAS_ORIGIN
: "${MAP_CONTEXT_DIR:?}" "${MAP_WORLD_DIR:?}" "${REGION_TABLES:?}"
export MAP_CONTEXT_DIR MAP_WORLD_DIR
build=experiments/terrain/build
mkdir -p .qa
out=$(mktemp -d "$PWD/.qa/atlas-build-XXXXXX")
index="$(dirname "${REGION_TABLES%%:*}")/$(basename "$out").sqlite"
MAP_DRIVE_TIMES="$REGION_TABLES" node "$build/index-drive.mjs" "$index"
inventory="$REGION_TABLES"
if [ -n "${MAP_ORIGIN_DRIVES:-}" ]; then
  : "${MAP_COMMUTE_MENU:?}"
  export MAP_ORIGIN_DRIVES MAP_COMMUTE_MENU
  inventory="$inventory:$MAP_ORIGIN_DRIVES"
fi
MAP_DRIVE_TIMES="$inventory" node "$build/stage-static.mjs" "$out/complete"
MAP_DRIVE_TIMES="$index" node --max-old-space-size=4096 \
  "$build/atlas.mjs" "$out/complete" "$out/atlas" > "$out/summary.json"
node --max-old-space-size=4096 "$build/check-atlas.mjs" \
  "$out/atlas" "$out/complete" > "$out/checked.json"
node deploy/origin/stage-atlas.mjs "$out/atlas" "$out/checked.json" > "$out/static.json"
cat "$out/summary.json" "$out/checked.json" "$out/static.json"
```

[El verificador](../../experiments/terrain/build/check-atlas.mjs) abre los archivos con el lector del navegador, compara cada celda y cada red con su original y reconstruye la exportación de tiempos. [El empaquetador de entrega](stage-atlas.mjs) copia únicamente los nombres permitidos a un sitio temporal limpio y vuelve a comprobar tamaños y SHA-256. El subdirectorio `runtime/` contiene índices del contenedor. Mantén ese directorio fuera del sitio estático.

## Servir con Cloudflare Pages

Conserva la URL exclusiva de cada entrega. El host de la rama y el de producción de Pages pueden cambiar de contenido. Publica el directorio `site` recién comprobado con Wrangler desde una carpeta sin proyecto de Workers o Pages asociado. Usa un proyecto de subida directa dedicado a archivos estáticos y una rama de pruebas. Para crear uno nuevo sigue las [instrucciones de Direct Upload](https://developers.cloudflare.com/pages/get-started/direct-upload/).

```sh
: "${ATLAS_PROJECT:?Select the static Pages project}"
release=$(node -p "require('$out/static.json').release")
static_site=$(node -p "require('$out/static.json').site")
(
  cd "$(dirname "$static_site")"
  wrangler pages deploy "$static_site" --project-name="$ATLAS_PROJECT" --branch="atlas-$release"
)
```

Copia el origen HTTPS de esa [entrega única](https://developers.cloudflare.com/pages/configuration/preview-deployments/) en `MAP_ATLAS_ORIGIN`, sin barra, ruta ni parámetros. Comprueba el manifiesto remoto antes de empaquetar la web. El único prefijo de un atlas es el inicio del SHA-256 del manifiesto, con 24 caracteres hexadecimales.

```sh
: "${MAP_ATLAS_ORIGIN:?Set the exact HTTPS deployment origin}"
export MAP_ATLAS_ORIGIN MAP_ATLAS_DIR="$out/atlas/runtime"
base="$MAP_ATLAS_ORIGIN/$release/"
curl -fsS -D "$out/headers.txt" -o "$out/remote.json" "${base}manifest.json"
cmp "$out/remote.json" "$out/atlas/public/$release/manifest.json"
```

- El sitio contiene `404.html` para rechazar rutas desconocidas y `_headers` para permitir GET anónimos, indicar `noindex` y conservar un año las respuestas inmutables. Los archivos binarios ya contienen gzip. Evita recomprimirlos o declarar su compresión interna como `Content-Encoding`. El lector abre el contenido tras la decodificación HTTP.
- El contenedor añade solo el origen fijado a `connect-src`. Comprueba también la política del proxy de la web. Una segunda política aplicada por el proxy puede bloquear la descarga aunque el contenedor la permita. Revisa las políticas en modo de informe antes de convertirlas en obligatorias.
- El empaquetador reserva margen bajo los [límites de Pages](https://developers.cloudflare.com/pages/platform/limits/) de 20.000 archivos y 25 MiB por archivo del plan gratuito. Si se agota, reagrupa y vuelve a medir el peso de una visita antes de subir. Las [peticiones estáticas](https://developers.cloudflare.com/pages/functions/pricing/) quedan fuera de la facturación de Functions. Conserva esta ruta sin funciones, sin proxy por Vercel y sin redirecciones a un almacén privado.

## Compilar y comprobar la web

Sigue la [preparación privada](README.md#preparación-privada) exportando las dos variables del atlas desde antes de `prepare-map.mjs`. La imagen de Vercel fija las dos en su Dockerfile y recibe solo los índices necesarios bajo `/srv/app/data/atlas`. Los ajustes de la vista local por sí solos nunca activan la entrega pública. Una configuración parcial, un menú obsoleto o una suma distinta impiden arrancar.

```sh
# Con la edición, los orígenes, la caché y el atlas ya exportados
node prepare-map.mjs > "$out/web.json"
next=$(node -p "require('$out/web.json').file")
export MAP_BUNDLE_FILE="$next"
# Al actualizar la interfaz sobre el mismo catálogo, conserva pestañas antiguas
if [ -n "${PREVIOUS_MAP_BUNDLE:-}" ]; then
  node deploy/origin/transition.mjs "$PREVIOUS_MAP_BUNDLE" "$next" "$out/transition.sqlite"
  export MAP_BUNDLE_FILE="$out/transition.sqlite"
fi
node deploy/origin/check.mjs
MAP_CHECK_COUNTS=0 node deploy/origin/check.mjs
node --test experiments/terrain/*.test.mjs
node experiments/terrain/check-attribution.mjs
node deploy/origin/stage.mjs > "$out/web-stage.json"
```

Repite las comprobaciones tras extraer el paquete como indica la guía de origen. Cuando pruebes desde el directorio extraído apunta `MAP_ATLAS_DIR` a su propia copia de `data/atlas`. El comprobador de atribución necesita Chrome y Playwright Core. La comprobación de contadores emplea una clave efímera y un destino temporal.

Para producir una candidata en el proyecto Vercel ya enlazado, conserva el directorio de subida fuera de Git. Confirma la organización y el proyecto en el enlace local y revisa el manifiesto de archivos. Desde el directorio de subida ejecuta el despliegue en el [entorno de producción sin asignar el dominio](https://vercel.com/docs/cli/deploy#skip-domain).

```sh
vercel deploy --prod --skip-domain --scope "$VERCEL_TEAM" --yes
```

Esta entrega recibe variables de producción y puede ser accesible desde su URL. No incluyas secretos en los archivos. El cliente usa su propia API en la URL de Vercel. El servidor exige que `Host` y `Origin` coincidan con el `VERCEL_URL` del proceso para aceptar ese origen de prueba. Esas consultas directas se excluyen de los recuentos. Los enlaces compartidos apuntan a la web canónica. La recepción de empresas sigue en la web principal. Evita envíos reales durante las pruebas.

De vuelta en el repositorio, indica el origen de la candidata, sin la ruta `/map`. El siguiente control usa los casos de Madrid y Valdemoro de la edición mundial. Adapta las localidades y la consulta si usas una edición diferente. Las comprobaciones emplean POST sin marca de resultados, DNT y GPC. `--times` descarga también la tabla reutilizable. El navegador normal no la necesita.

```sh
: "${CANDIDATE_ORIGIN:?Exact HTTPS candidate origin}"
node deploy/origin/verify-atlas.mjs "$CANDIDATE_ORIGIN" "$base" --times
node deploy/origin/verify-audio.mjs "$CANDIDATE_ORIGIN"
```

1. Confirma el ID del despliegue, su estado, el atlas de `map-data`, la huella de `map.js` y que el alias activo sigue en la versión anterior. `/map-version.json` identifica el catálogo. Dos interfaces pueden compartir ese identificador.
2. Prueba búsquedas reales en Chromium, WebKit y Firefox, también con pantalla estrecha. Comprueba el cambio de tiempo a distancia y de vuelta, el zoom manual, el mapa sin carreteras y la navegación con teclado. Bloquea el host estático y confirma que la lista y el filtro se mantienen.
3. Tras autorizar y realizar la promoción por separado, repite ambos controles en el dominio público. Comprueba también las páginas de empresa, la caché, los robots, las imágenes de búsqueda, una pestaña abierta con la versión anterior y los enlaces compartidos. Verifica los dominios permitidos por el sitio principal y conserva la entrega anterior.

### Ensayar una pérdida de conexión

En la candidata con cobertura de Madrid, [el ensayo de recuperación](verify-recovery.mjs) bloquea el atlas dentro de un navegador aislado, abre una búsqueda a 45 minutos y vuelve a permitir la conexión antes de pulsar **Try again**. Verifica los resultados, las selecciones, la escala y el trazado. El botón recupera los archivos que faltan. La búsqueda y las redes sanas se mantienen. La prueba omite los contadores de uso y bloquea los envíos a terceros. Con la interceptación de red activa, Playwright deshabilita la caché HTTP. Mide las visitas repetidas en otra sesión sin interceptación.

Para reproducir el ensayo con los tres motores puedes instalar las herramientas en una carpeta temporal. Si ya tienes Playwright Core y sus navegadores, basta con el bucle. Con Chrome instalado puedes indicar `CHROME_CHANNEL=chrome` en la prueba de Chromium.

```sh
lab=$(mktemp -d)
npm install --prefix "$lab" --ignore-scripts --no-audit --no-fund playwright-core@1.66.0
export NODE_PATH="$lab/node_modules"
node "$NODE_PATH/playwright-core/cli.js" install chromium webkit firefox
for engine in chromium webkit firefox
do
  node deploy/origin/verify-recovery.mjs "$CANDIDATE_ORIGIN" "$base" "$engine"
done
```

Con Chrome instalado, comprueba también el [zoom y recentrado en San Francisco](../../experiments/terrain/check-drive-zoom.mjs). El ensayo desplaza el punto de origen fuera de la vista, comprueba que las rutas siguen visibles y pulsa el intervalo activo. El recentrado debe conservar los resultados sin volver a pedirlos.

```sh
CITY_HOST="$CANDIDATE_ORIGIN" MAP_CHECK_BASE="$base" node experiments/terrain/check-drive-zoom.mjs
```

### Si falla la compilación en Vercel

Conserva el ID del despliegue y el manifiesto local. Comprueba el alias activo con `vercel inspect`, revisa `vercel inspect <id> --logs` y distingue la autenticación, construcción y subida al registro. `vercel doctor` y `vercel vcr inspect dockerfile` en el directorio enlazado permiten revisar el proyecto y el registro. Un 403 en la conexión al registro por sí solo no demuestra que se haya agotado el espacio. Evita borrar imágenes o cambiar permisos para resolver un fallo sin diagnosticar.

Si la vinculación es correcta y se necesita descartar una caché defectuosa, se puede añadir [`--force`](https://vercel.com/docs/cli/deploy#force) al comando de candidata manteniendo `--skip-domain`. Esto consume otra compilación. Comprueba que se haya completado y que el alias anterior se mantenga antes de probar la nueva URL.

## Actualización, coste y recuperación

- Con la misma cartografía y los mismos centros conserva el host de Pages y su prefijo de contenido. Al cambiar las ofertas actualiza el índice del catálogo y regenera el menú de salidas si está activo. Verifica que el identificador de los archivos públicos siga siendo el mismo antes de reutilizar la URL. Un menú cuyo formato o catálogo haya cambiado requiere un nuevo índice de aplicación.
- Para un centro nuevo o desplazado revisa los tiempos entrantes y salientes con la [reserva local](../../experiments/terrain/BUILD.md#when-a-town-gets-its-first-job). Conserva los cálculos no afectados. Cuando cambie el conjunto geográfico, usa un directorio completo y una nueva URL versionada. Comprueba las atribuciones si cambia alguna fuente.
- El buscador ajusta las vistas previas al ritmo de escritura, aprovecha respuestas locales y mantiene el envío explícito. El origen revalida documentos y recursos cuando corresponde. No caches POST, direcciones personales ni resultados de texto libre en una caché compartida. La entrega estática opcional de la aplicación es independiente de la cartografía. Mide [peticiones y consumo](README.md#medir-el-resultado-sin-descargar-registros-individuales) antes y después en ventanas comparables. Un descenso en peticiones de vista previa no predice por sí solo la factura.
- Si falta un bloque, comprueba el SHA-256, las cabeceras CORS, la política del sitio, el código HTTP y la compresión. Para recuperar contenido dañado restaura los mismos bytes verificados. Un cambio de bytes requiere una nueva versión. Si el incidente afecta a filtros o recuentos, vuelve al contenedor probado anterior con su edición y su origen estático. La [transición](TRANSITION.md) conserva recursos por huella cuando la edición del catálogo no cambia. Conserva también las URL antiguas de Pages mientras puedan seguir usándolas pestañas y enlaces.
- Para servir la versión básica de forma independiente, elimina ambas variables del atlas y vuelve a compilar, comprobar y empaquetar. El servidor no necesita archivos externos de rutas para el filtrado por distancia.

### Renovar las salidas al cambiar el catálogo

Conserva una copia del atlas validado y los ficheros de nombres usados para `commute-menu.mjs`, incluidos los municipios que ya tienen ofertas. Antes de compilar el nuevo origen, desde la raíz, selecciona la edición cerrada y el origen HTTPS del atlas actual. El directorio de salida debe ser nuevo y su carpeta padre debe existir.

```sh
(
  unset MAP_SITE_ORIGIN MAP_PRIVATE_EDITION_ROOT
  export MAP_EDITION="$NEW_EDITION" MAP_ATLAS_ORIGIN="$EXISTING_ATLAS_ORIGIN"
  node experiments/terrain/build/renew-menu.mjs "$OLD_RUNTIME" "$NEW_RUNTIME" "$NAMES"
)
```

Si tienes varias listas de nombres añade sus rutas como argumentos. Solo funciona con un atlas que ya incluye menú y trayectos suplementarios. La herramienta verifica las redes y las fechas, contrasta los orígenes con las ciudades de la nueva edición y vuelve a abrir el resultado como lo hará el servidor. Un municipio que ahora tiene ofertas puede salir del menú y convertirse en destino de búsqueda. Revisa los totales y distingue las salidas con tiempo en coche de las que solo admiten distancia.

El identificador de los mapas públicos y los archivos de tiempos se conservan. Cambian el menú, su huella y el manifiesto local que lo referencia. Apunta `MAP_ATLAS_DIR` al nuevo directorio para la compilación, comprueba los resultados y conserva el anterior para poder volver atrás. Este proceso se ejecuta una vez por cambio de catálogo cerrado, fuera de las consultas. Para añadir tiempos o corregir centros desplazados usa el proceso de reserva descrito arriba.

## Descarga y formato reutilizable

Abre **Code and licenses** en la página de la historia. El enlace al manifiesto apunta a los archivos exactos de esa entrega. El fichero de tiempos es una descarga directa. La interfaz mantiene un crédito enlazado a [OpenStreetMap](https://www.openstreetmap.org/copyright) cuando se usa la capa o la vista de trayectos. Tras ocho segundos la etiqueta se recoge en el icono de información, visible y accesible por teclado. Con movimiento reducido permanece el texto. Las imágenes sociales públicas usan los contornos geográficos básicos y los recuentos correctos del filtro. Las calles y las polilíneas OSM quedan fuera del dibujo. Si se añaden a una imagen, incluye en ella el crédito correspondiente según las [directrices de atribución](https://osmfoundation.org/wiki/Licence/Attribution_Guidelines).

Los datos geográficos adaptados se ofrecen bajo [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/). Véanse las [fuentes y licencias](../../THIRD_PARTY.md) para OpenStreetMap, Protomaps, Geofabrik, GeoNames, Natural Earth y Maki. El código de los lectores se distribuye con el repositorio. Usa el [lector](../../experiments/terrain/archive.js) del mismo formato y valida los archivos contra el manifiesto.

| Archivo | Formato 1 |
| --- | --- |
| `manifest.json` | JSON UTF-8. Cada fila de `files` contiene nombre relativo, longitud en bytes y SHA-256 completo del archivo almacenado. Incluye fechas de carreteras, territorios, atribución, licencia y modificaciones. |
| `times.jsonl.gz` | JSON por líneas comprimido con gzip. Cada línea incluye `country`, `date`, `origin` con ID GeoNames, latitud y longitud, `keys` para la red inicial y el suplemento si existen, y `times` con tuplas de ID, latitud, longitud y minutos. Un sentido no implica el inverso. Filas con geometría pueden carecer de tiempos. |
| `g-X-Y.bin` | Ventana de la cuadrícula global de 16 por 16, JSON comprimido con gzip. Para cada zoom de 7 a 10 se guardan x e y iniciales, ancho, alto, máscara y una tabla base64 de enteros de 16 bits en orden de bytes menor primero. Cada posición referencia un bloque. Máscaras 2 y 3 indican agua, 4 y 5 tierra. Ambas superficies se generan sin descargar una celda. |
| `t-N.bin` | Celdas XYZ de un nivel agrupadas en orden espacial. Las claves de cada registro tienen la forma `z-x-y`. [paint.js](../../experiments/terrain/paint.js) interpreta sus geometrías. |
| `r-N.bin` | Redes por clave de contenido. N se obtiene desplazando tres bits a la derecha los primeros cuatro dígitos hexadecimales de la clave. Los primeros 24 caracteres del SHA-256 de la red coinciden con la clave. [routes.mjs](../../experiments/terrain/routes.mjs) interpreta cada registro. |

Cada bloque `t` o `r` es un flujo gzip. Ya expandido, comienza con cuatro bytes de longitud del índice (entero sin signo, orden menor primero), seguidos del índice JSON UTF-8 de pares de clave y longitud, y los registros concatenados en ese orden. El lector limita cada bloque expandido a 4 MiB y rechaza duplicados, contenido sobrante y límites incorrectos. Un ejemplo de lectura y comprobación completa se encuentra en [check-atlas.mjs](../../experiments/terrain/build/check-atlas.mjs).
