# Informe privado de demanda del mapa

El informe responde a tres preguntas. ¿Qué profesiones, empresas y zonas busca la gente? ¿Dónde faltan resultados? ¿Cuánto tarda en responder el buscador? La unidad es una **búsqueda que llegó al servidor**, nunca una persona. La instalación inicial tiene desactivada la recogida de recuentos.

## Visitas al mapa en Vercel

En el proyecto de Vercel que sirve **career-ops.org** abre **Analytics** y selecciona la ruta **/map** en producción. La web principal recibe la medición del navegador aunque otro despliegue sirva el mapa. El recuento empieza cuando se publica la integración. Los registros HTTP anteriores permiten estudiar solicitudes, pero no reconstruir visitantes únicos.

- **Páginas vistas.** [El navegador](public/usage.js) solicita el script del mismo dominio al hacerse visible la portada o una búsqueda compartida. Desactiva la navegación automática y permite una sola vista por documento. Una recarga puede sumar otra. El directorio, las fichas de empresa y las previsualizaciones quedan fuera.
- **Visitantes.** [Vercel](https://vercel.com/docs/analytics/privacy-policy) estima visitantes mediante una huella temporal derivada de la petición. La sesión caduca a las 24 horas. El navegador, el dispositivo, el país aproximado de la conexión y el sitio de procedencia pueden aparecer en el panel. El país elegido en una búsqueda pertenece al informe de demanda y puede ser distinto.
- **Privacidad.** El filtro [beforeSend](https://vercel.com/docs/analytics/redacting-sensitive-data) sustituye la dirección entera por `https://career-ops.org/map`. Una búsqueda compartida puede llevar texto incluso en la ruta. La página desactiva la cabecera de referencia de los recursos y omite la medición cuando la referencia externa incluye una ruta o parámetros. El SDK descarta las referencias internas. Si el navegador impide comprobar el almacenamiento o ya existe una identidad de Analytics, se omite la vista.
- **Exclusiones.** El mapa comprueba la preferencia local, GPC, Do Not Track y la señal del anfitrión antes de solicitar el script y al procesar el evento. Una exclusión posterior no borra vistas anteriores. Bloquear el script deja operativo el buscador. El mapa no activa cookies de Analytics ni eventos personalizados.
- **Cabeceras HTTP.** El [servidor](server.mjs) también comprueba `DNT` y `Sec-GPC` en la respuesta privada de `/map-country.json`. El mapa reutiliza esa petición. Si no empezó o se canceló al cambiar de escena, pide solo las cabeceras mediante `HEAD` una vez tras la carga. Una denegación explícita nunca provoca un reintento. El proxy debe conservar ambas señales, `Cache-Control: private, no-store` y `X-Map-Allow-Counts`. Solo el valor `1` en una respuesta correcta y sin almacenamiento permite cargar Analytics. El valor `0`, un error o la ausencia de esa cabecera impiden el envío de la vista. Comprueba ambos métodos con y sin cada señal al cambiar de proxy.

Si el navegador impide leer el almacenamiento, el mapa omite la vista y mantiene el control de los recuentos semanales en la pestaña actual. DNT y GPC excluyen ambos recuentos.

Una denegación impide medir la vista durante toda la vida de ese documento. Si cambia la señal HTTP y una nueva respuesta privada confirma el cambio, las búsquedas posteriores pueden volver a contar. El servidor comprueba la señal en cada petición. Si el navegador permite leer una exclusión guardada pero impide eliminarla, el control permanece marcado y explica qué ha ocurrido.

Para evitar que una ráfaga distorsione el informe, cada proceso del servidor admite hasta 40 observaciones seguidas por dirección de red y recupera 40 por minuto. El límite se aplica también a los resultados precalculados. Al agotarse, el usuario sigue recibiendo los resultados disponibles. La dirección solo interviene en el límite en memoria y queda fuera del informe.

El panel y el informe privado tienen coberturas y unidades distintas. Las visitas carecen de un identificador común con las búsquedas. Dividir los recuentos semanales entre las visitas no permite calcular la proporción de visitantes que buscó empleo.

Para comprobar la integración sin enviar datos, ejecuta `node --test test/pageviews.test.mjs test/usage.test.mjs`. En pruebas de navegador intercepta las solicitudes a `/_vercel/insights/` antes de abrir la página. Comprueba el cuerpo y las cabeceras de la vista, incluidos los enlaces con ruta, parámetros y fragmento. Los cambios de escena y de filtro deben dejar el número de vistas en uno.

## Abrir el informe en el equipo propietario

Usa un checkout de confianza con las dependencias instaladas. Para sincronizar producción necesitas la CLI de Vercel con acceso al proyecto y la clave privada original en este equipo. Define MAP_REPORT_PROJECT y MAP_REPORT_SCOPE en tu terminal con los nombres de tu proyecto y equipo. En macOS, el siguiente comando sincroniza, genera los tres ficheros y abre el HTML en Chrome.

```sh
npm run metrics:open
```

| Comando | Resultado |
| --- | --- |
| `npm run metrics` | Descarga los lotes pendientes, comprueba los datos y genera el informe de producción sin abrir el navegador |
| `npm run metrics -- --offline` | Regenera producción a partir de las descargas anteriores, sin conexión |
| `npm run metrics:local` | Lee solo las pruebas en disco de este equipo |
| `npm run metrics -- --demo --html=/tmp/map-example.html` | Crea una demostración ficticia en una ruta nueva, sin leer datos del propietario |

El directorio por defecto es `~/.career-ops-map-metrics/`. Los ficheros de producción se llaman `production.map-report.html`, `production.map-report.csv` y `production.map-report.json`. Las pruebas locales llevan el prefijo `local`. El HTML incluye sus propios datos y funciona sin conexión. **Los tres informes contienen recuentos en claro**. Guárdalos fuera de Git, del alojamiento, de las carpetas compartidas y de las rutas servidas por HTTP. Quien tenga acceso a tu cuenta del sistema o a los archivos podrá leerlos.

Al abrir el HTML puedes elegir la semana UTC, la categoría, el orden y el texto que quieres encontrar en las etiquetas. Para comparar periodos en otra herramienta utiliza el CSV. Las columnas `with_results` y `no_results` representan búsquedas con alguna oferta y búsquedas sin ofertas. `total` suma las dos. Una celda sin datos suficientes no demuestra ausencia de demanda. El JSON conserva los nombres del catálogo y los valores en filas de cuatro elementos, en el orden dimensión, etiqueta, con resultados y sin resultados.

## Primera instalación

1. En el ordenador del propietario ejecuta `npm run metrics:init` una sola vez. Crea el directorio con modo 0700 y `map-owner.pem` con modo 0600. Solo se imprime la asignación de la **clave pública**. Para volver a obtenerla ejecuta `node usage-report.mjs --public`.
2. Guarda una copia de seguridad cifrada de la privada en un lugar bajo tu control. Si pierdes esa clave, el alojamiento no puede recuperar los informes antiguos. Si restauras el directorio, recupera la clave junto con los lotes. Conserva los permisos originales.
3. En el proyecto del contenedor vincula un almacén **privado** de Vercel Blob. Comprueba que suministra `BLOB_READ_WRITE_TOKEN`. Añade `MAP_DEMAND_STORAGE=blob` y `MAP_DEMAND_PUBLIC_KEY` con el valor público del paso 1 al entorno de producción del servidor. Deja `MAP_DEMAND_DIR` sin configurar. Reinicia con ese entorno. La compilación del navegador no necesita credenciales.
4. Mantén `POST /api/map` y `POST /api/places` en el mismo origen público. El proxy debe transmitir el método, el cuerpo de formulario, `Content-Type`, `Origin`, `DNT` y `Sec-GPC`. Desactiva la captura de cuerpos en diagnósticos de infraestructura. No hay un panel público ni una ruta de escritura independiente.
5. Ejecuta `npm run metrics` desde el primer equipo. Cuando la CLI permite leer la configuración del contenedor, el lector comprueba que el destino es Blob y que la clave pública corresponde a la privada local. Indica el proyecto y el equipo con las variables locales MAP_REPORT_PROJECT y MAP_REPORT_SCOPE o usa `npm run metrics -- --project=mi-proyecto --scope=mi-equipo`. La opción `--dir=/ruta/privada` cambia el directorio del propietario, también durante el alta.

### Si la CLI oculta los valores de producción

Las variables marcadas como sensibles pueden llegar vacías al lector. Puedes mantener esa protección y verificar en local la configuración pública de la entrega. Usa un archivo de confianza fuera del repositorio que contenga exactamente dos líneas, `MAP_DEMAND_STORAGE=blob` y la asignación pública de la entrega, `MAP_DEMAND_PUBLIC_KEY=...`. Nunca incluyas una clave privada ni el token. Con el mismo proyecto y equipo que usarás al sincronizar, ejecuta una sola vez lo siguiente.

```sh
node usage-report.mjs --pin-source=/ruta/privada/production-public.txt
npm run metrics
```

El lector guarda en `production-target.json` el equipo, el proyecto y la huella pública del destinatario. Para sincronizar sigue necesitando el token de lectura del almacén privado que proporciona Vercel. Rechaza otro equipo o proyecto, una clave diferente o cualquier valor visible que contradiga la entrega. Solo descarga el prefijo derivado de la clave local. La comprobación de una entrega guardada no puede verificar si alguien ha cambiado después las variables ocultas. Si no llegan lotes, comprueba el contenedor en ejecución antes de interpretar el informe vacío.

Para desactivar los recuentos elimina `MAP_DEMAND_PUBLIC_KEY` y reinicia el servidor. El buscador sigue funcionando. Una clave mal formada o dos destinos simultáneos también los desactivan. No se envía la clave privada a Vercel. El lector ejecuta el proceso de descarga con `vercel env run` para el proyecto indicado y procesa los lotes en local. Usa solo versiones revisadas de estas herramientas.

### Prueba de un servidor local

Con un catálogo de pruebas preparado y permisos de propietario, ejecuta en una sesión de shell que no use el destino de producción.

```sh
unset MAP_DEMAND_STORAGE BLOB_READ_WRITE_TOKEN
export MAP_DEMAND_PUBLIC_KEY="$(node usage-report.mjs --public-value)"
export MAP_DEMAND_DIR="$HOME/.career-ops-map-metrics/local"
node server.mjs 3211 --story-trial
```

El directorio local lo crea el alta. El proceso escribe grupos completos, por defecto al minuto de completar el primer grupo pendiente. Para verlos ejecuta `npm run metrics:local`. Las pruebas automáticas usan destinos desechables. No generes búsquedas artificiales en producción para llenar el informe.

## Cómo se convierte una búsqueda en un recuento

1. [El navegador](public/data.js) envía las búsquedas dinámicas y el autocompletado por POST para que el texto no forme parte de la dirección de esa petición. Solo una búsqueda intencional de primera página lleva `action=results`. [Las preferencias](public/usage.js) omiten esa marca cuando se ha pedido la exclusión desde el mapa, el navegador indica GPC o DNT o la web anfitriona lo impide. La única preferencia que guarda este módulo es la exclusión. Las vistas previas, otras páginas, enlaces GET y detalles de ofertas no cuentan.
2. [El servidor](server.mjs) valida el formulario, comprueba por su cuenta DNT y GPC y retira la marca antes de buscar. Solo cuenta respuestas correctas al terminar su envío. Puede reutilizar su caché. Los ejemplos incorporados en la página, los resultados ya disponibles en la pestaña y los fallos de red no provocan peticiones adicionales.
3. [El clasificador](search-demand.mjs) solo devuelve etiquetas reconocidas del catálogo y del vocabulario de profesiones y tecnologías. Una expresión libre desconocida incrementa la categoría `coverage/other`. No se guarda su texto. Las empresas se cuentan al filtrarlas como tales. Se distinguen países, ciudades, modalidad y profesión. Solo se cruza una profesión con un país si hay exactamente uno de cada tipo. Un país puede ser un filtro de elegibilidad para remoto. No indica desde dónde buscó alguien.
4. [Los contadores](map-insights.mjs) trabajan en memoria por proceso y por semana desde el lunes UTC. Cada columna de cada etiqueta necesita cinco búsquedas. Si se observan siete búsquedas con resultados y tres vacías para una profesión, el informe muestra cinco con resultados y todavía ninguna vacía. Los restos de uno a cuatro esperan en memoria hasta formar grupo, se descartan al cambiar de semana y se pierden al reiniciar. Una misma persona podría generar varias búsquedas.
5. Los grupos se ordenan y cifran en lotes JWE con ECDH-ES y AES-256-GCM. El destino remoto agrupa escrituras durante cinco minutos desde el primer grupo pendiente y el cierre ordenado intenta vaciar los grupos completos. Los objetos tienen caducidad de 90 días. La clave pública determina un prefijo independiente y la huella SHA-256 de los bytes identifica cada lote. El nombre del objeto incluye la semana. El almacenamiento también conoce hora de escritura y tamaño.
6. [El lector](usage-report.mjs) descarga los lotes que faltan, verifica las huellas, descifra y suma una sola vez cada lote. Un lote corrupto o una sincronización fallida interrumpe la actualización. El archivo descargado y los informes locales persisten hasta que el propietario los borre. Sincroniza antes de que caduquen los objetos en remoto si quieres conservar el histórico.

### Límites al interpretar los resultados

- Compara tendencias y huecos de cobertura. Los totales son parciales, en múltiplos de cinco. La fragmentación entre procesos, la caché del navegador, la exclusión voluntaria y las interrupciones reducen la cobertura. Cada proceso limita las etiquetas en memoria. Si el destino falla se pueden perder lotes. El servidor nunca escribe su contenido en un registro alternativo.
- Para volumen utiliza `total/all`. No sumes ciudades, empresas o categorías para obtener el total. Una búsqueda puede incluir varios filtros y cada serie tiene su propio umbral. La latencia refleja tiempo del servidor hasta terminar la respuesta, incluidas las cachés. No mide la experiencia visual completa.
- No hay identificadores de visitante, IP, sesiones, consultas literales, coordenadas personales, CV ni tarjetas de ofertas en el informe. El servicio sí procesa filtros para buscar y direcciones de red para entregar la respuesta y limitar abusos. Los enlaces compartidos pueden incluir filtros en su URL. Revisa por separado los registros de red, acceso y observabilidad de tu instalación.
- Las agrupaciones reducen los detalles guardados. No prueban que haya cinco personas distintas ni impiden que quien controle el servidor modifique código o genere tráfico. Revisa los permisos del proyecto y las condiciones de tu despliegue. Antes de publicar un análisis, revisa por separado qué cifras agrupadas deseas divulgar.

## Verificación sin datos reales

```sh
node --test test/usage.test.mjs test/data.test.mjs
```

La [prueba del contenedor](deploy/origin/check.mjs) usa una clave efímera y un destino temporal. Verifica los casos de cuatro y cinco búsquedas y el descifrado. Con `MAP_CHECK_COUNTS=0` comprueba la misma web sin recogida. Los detalles del despliegue se encuentran en [la guía de origen único](deploy/origin/README.md).
