# Actualización incremental del catálogo en Azure

Cada 30 minutos la API de GovMarket compara el listado oficial de licitaciones activas con los códigos externos guardados. Inserta los códigos nuevos; en los existentes actualiza estado, cierre y observación cuando corresponde, conservando su detalle. La clave única del código externo evita duplicados.

La cola persistente consulta el detalle de las novedades y del fondo antiguo incompleto. No vuelve a descargar las fichas que ya están completas. Los procesos activos sin fecha de cierre también entran en la cola para resolver ese dato; no cuentan como vigentes ni generan notificaciones hasta tener un cierre futuro confirmado. Se conservan las licitaciones históricas.

El detalle almacena descripción, fechas, comprador, ubicación, ítems y categorías oficiales, moneda y monto cuando la fuente lo informa. Un monto ausente permanece desconocido. Se comprueban el código solicitado, la estructura y la integridad del listado de ítems antes de marcar la ficha como completada. Los listados activos vacíos o truncados conservan el catálogo anterior.

## Ejecución y límites

- Programador NestJS dentro de App Service; no depende del computador del usuario.
- Cada 30 minutos, a los minutos 00 y 30, zona `America/Santiago`.
- Día, 07:00–21:59: hasta 25 detalles por ciclo; noche, 22:00–06:59: hasta 100.
- Una consulta al listado por ciclo, más las consultas de detalles pendientes. Con estos lotes, unas 2.598 consultas diarias como máximo teórico en un día de 24 horas, antes de considerar pausas, fallos o una cola vacía. El presupuesto de 24 horas también incluye consultas manuales del mismo ticket en esta base.
- Presupuesto de activación recomendado: 3.000 solicitudes por 24 horas, inferior al límite del proveedor. La base solo conoce las consultas registradas por este control; otros entornos con el mismo ticket pueden consumir cuota adicional.
- Separación mínima recomendada entre solicitudes: 2.500 ms, compartida mediante PostgreSQL.
- HTTP 429: detiene el lote sin reintento inmediato. Persiste `Retry-After` completo, aunque supere un minuto o un día, y una espera de respaldo de 60 minutos, duplicada tras limitaciones consecutivas hasta 24 horas. Se respeta la espera mayor. Una respuesta válida posterior reinicia la progresión. El próximo ciclo permitido retoma la cola.
- Un registro único por ventana de 30 minutos impide que varias instancias ejecuten el mismo ciclo. Un bloqueo de sesión protege la ingesta frente a otros procesos. Tras un cierre abrupto se retoma la cola en una ventana posterior; el registro interrumpido conserva `en_curso` como evidencia, no implica que el trabajo siga ejecutándose.

Fuente: [políticas de la API de ChileCompra](https://www.chilecompra.cl/api/), que indican límite por ticket, restricciones posibles por IP y horario recomendado para cargas masivas. El control local no garantiza que el proveedor autorice todas las consultas presupuestadas.

## Publicación y activación

1. Compilar y probar la rama. Mantener ambas banderas desactivadas durante el despliegue y la migración.
2. Publicar el código mediante el flujo de GitHub Actions existente.
3. En el SSH de **App Service**, situado en `/home/site/wwwroot`, ejecutar:

   ```bash
   cd /home/site/wwwroot
   node apps/api/scripts/actualizacion-azure.cjs --migrar
   ```

   El operador necesita un respaldo reciente. El script verifica host, base y usuario, toma el bloqueo de ingesta y permite exclusivamente la migración `AutomatizarActualizacionCatalogo1795568400000`, en una transacción. No ejecuta otras migraciones pendientes. Crea dos tablas operativas; no modifica ni elimina licitaciones, usuarios ni pagos. Repetirlo con la migración ya aplicada es válido.

4. En App Service → Variables de entorno / Configuración de la aplicación, establecer:

   | Variable | Valor de activación |
   |---|---|
   | `MERCADO_PUBLICO_CONSULTAS_HABILITADAS` | `true` |
   | `AUTOMATIZACION_HABILITADA` | `true` |
   | `MERCADO_PUBLICO_MAX_SOLICITUDES_24H` | `3000` |
   | `MERCADO_PUBLICO_DELAY_MS` | `2500` |
   | `MERCADO_PUBLICO_PAUSA_429_MINUTOS` | `60` |
   | `AUTOMATIZACION_LIMITE_POR_CICLO` | `25` |
   | `AUTOMATIZACION_LIMITE_NOCTURNO` | `100` |

   Guardar y esperar el reinicio. No cambiar ticket, secretos ni credenciales de la base.

5. Verificar **Always On / Siempre activado** en un plan que lo admita. El programador dentro de la API requiere que App Service permanezca activo; si el plan no admite esta opción, debe decidirse un ejecutor externo antes de dar por operativa la programación. No cambiar el plan ni asumir nuevos costos automáticamente.
6. Después del próximo minuto 00/30, desde el SSH ejecutar:

   ```bash
   cd /home/site/wwwroot
   node apps/api/scripts/actualizacion-azure.cjs --estado
   ```

   Debe mostrar el destino correcto, el ciclo reciente y su resumen. `completada` confirma el lote, no que todo el catálogo ya esté enriquecido; revisar `pendientes`, `con_detalle`, `con_comprador`, `con_region` y `con_categoria`. `pausada` muestra motivo y reanudación si existe. Conservar evidencia de dos ciclos distintos y contrastar la cobertura con www.govmarket.cl.

## Suspensión y seguimiento

Para detener nuevas extracciones, establecer ambas banderas en `false` y guardar. Se conservan catálogo, detalles completados, cola y consumo. Un cambio en el portal requiere reiniciar la aplicación para surtir efecto; una solicitud que ya estaba en curso puede terminar antes del reinicio.

No revertir la migración mientras el código que utiliza sus tablas esté desplegado. Para una reversión completa, apagar las banderas, desplegar primero el código anterior y después evaluar la reversión de las dos tablas operativas.

Las recomendaciones, alertas y dashboard siguen leyendo PostgreSQL. La actualización no cambia el perfil comercial, los pesos del match ni la interpretación de datos ausentes. No debe interpretarse la falta de monto, comprador o categoría como un valor inventado ni como cobertura completa.
