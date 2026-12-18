# Conservar las pestañas abiertas al cambiar la interfaz

Cuando dos versiones usen la misma edición del catálogo y la misma API HTTPS, prepara la siguiente en una copia. Mantén los dos ficheros de entrada cerrados y estables. Guarda la salida fuera del repositorio. Usa Node 26.

```sh
node deploy/origin/transition.mjs previo.sqlite nuevo.sqlite destino-inexistente.sqlite
```

El comando comprueba la integridad de las dos bases, el origen de API incrustado en la portada, el identificador de edición, la lista de recursos, sus rutas y las huellas de su contenido. Valida las representaciones Brotli y gzip frente a los bytes originales. Conserva las plantillas y los índices de búsqueda de la versión nueva y añade cada recurso ausente y sus variantes. Las claves de caché de las pestañas abiertas siguen resolviendo al contenido original.

La salida JSON identifica la copia mediante `file` y da los campos `resources`, `added`, `variants` (pares de representaciones añadidos), `bytes` y `version`. Usa `file` como `MAP_BUNDLE_FILE` para comprobar y empaquetar el candidato. El comando requiere un nombre de salida libre y elimina solo su copia si falla. Todavía tienes que verificar la aplicación y las URL de los recursos estáticos externos, que viven fuera de estos ficheros.

Si cambia el catálogo, prepara y valida su migración de forma independiente. Los identificadores y diccionarios de dos ediciones pueden diferir. Conserva el paquete anterior y su cartografía durante la transición y para volver a la versión previa.
