# Error intermitente al actualizar recomendaciones

Implementación validada localmente; consultar el historial de GitHub Actions para verificar su publicación y despliegue.

## Evidencia disponible

- El usuario observó el fallo en dos ocasiones al actualizar la página.
- La captura de Network registra recomendaciones canceladas a los 30,01 segundos. Health respondió HTTP 200 en 142 ms; otra petición de notificaciones tardó 15,54 segundos. Esto identifica el corte del cliente y episodios de demora, pero no determina qué fase del servidor los provoca.
- La captura muestra indicadores de recomendaciones sin respuesta y dos favoritos, que se consultan por separado.
- El cliente corta la búsqueda a los 30 segundos. El mensaje anterior no permite distinguir entre timeout, conexión, rechazo HTTP o respuesta no procesable.
- Recomendadas calcula el resultado sobre las candidatas y sus ítems antes de paginar. La consulta ya excluye el JSON original; no se debe atribuir el incidente a su descarga.
- El trabajo cacheado se invalida cuando cambia el catálogo. La ingesta puede provocar recálculos frecuentes mientras completa fichas.
- Una prueba local sintética de CPU con 2.000 fichas, 12 ítems por ficha y 20 capacidades tardó aproximadamente 10,9 segundos. No usó Azure, red ni base de datos y no demuestra la causa del incidente.

El timeout del cliente está identificado. Falta medir las fases SQL y matching y la contención de recursos para atribuir la demora. No hay evidencia de pérdida de licitaciones o eliminación de datos.

## Mitigación preparada

1. Mensajes diferentes para sesión, permisos, filtros/perfil, exceso de consultas, servidor, conexión, respuesta inválida y timeout.
2. Un solo reintento automático de GET ante problemas de conexión o HTTP 502/503/504, con espera, variación aleatoria y respeto a Retry-After. La suma de ambos intentos y la espera mantiene el límite total de 30 segundos. No repite automáticamente un timeout ni HTTP 400/401/403/429/500.
3. Botón «Reintentar búsqueda» en Oportunidades y Recomendadas. Repite los filtros aplicados y la página actual, sin aplicar accidentalmente cambios que el usuario todavía no confirmó.
4. Conserva en memoria el último resultado de ese contexto y lo identifica como pendiente de revalidación. En una recarga completa puede no existir un resultado anterior; no se inventan cifras ni se crea almacenamiento persistente de búsquedas.
5. Referencia de solicitud y duraciones en la API, también cuando falla el servicio. Registra búsquedas lentas desde cinco segundos. Los registros añadidos no contienen JWT, SQL, parámetros de búsqueda, claves ni contenido del error.
6. Prepara reglas de capacidades una vez por lote, normaliza y delimita cada campo una vez y deja de buscar cuando ya alcanzó la mejor evidencia posible. Conserva criterios, empates y explicaciones.
7. Cede ejecución entre fichas cuando el cálculo supera un bloque de ocho milisegundos. Una ficha individual grande puede exceder ese bloque; no es un límite estricto de duración por solicitud.

No modifica criterios ni pesos de compatibilidad, la ingesta, las cuotas de Mercado Público, dependencias, migraciones ni configuración de Azure. Evalúa todas las candidatas y conserva totales, filtros y paginación.

La comparación de CPU sobre las mismas 2.000 fichas sintéticas pasó de 10.381 a 3.766 ms (reducción aproximada del 64 %), con el resultado completo idéntico. Es una prueba local sin SQL, red ni Azure y no garantiza ese porcentaje de mejora en producción.

## Opciones según el diagnóstico

| Evidencia | Acción |
|---|---|
| Solicitud cancelada cerca de 30 segundos | Medir SQL y matching; optimizar el trabajo que excede el presupuesto. No aumentar el timeout como única solución. |
| HTTP 500 | Consultar el error de aplicación correspondiente. Con la mitigación desplegada se podrá correlacionar por referencia. |
| HTTP 502/503/504 | Revisar disponibilidad, reinicios, tiempos y recursos del App Service; reintentar únicamente fallos transitorios de forma acotada. |
| HTTP 401 | Validar de nuevo la sesión. |
| HTTP 403 o 400 | Revisar empresa, permisos, perfil y filtros conforme al motivo devuelto. |
| CPU elevada durante matching | Preparar reglas reutilizables por perfil, ceder ejecución entre lotes o precalcular por versión del catálogo; comprobar equivalencia de resultados antes de publicar. |
| Esperas o consultas lentas en PostgreSQL | Analizar la consulta con EXPLAIN y estadísticas; elegir índices según el plan real. |
| Contención coincidente con ingesta | Revisar tamaño y horario de lotes o separar el trabajo de fondo, preservando cuota y consistencia. |
| Recursos insuficientes después de optimizar | Evaluar un cambio de capacidad con mediciones y presupuesto. No se ha cambiado el plan. |

## Cómo completar el diagnóstico

Network ya permitió identificar el corte de 30 segundos. Tras publicar la mitigación, correlacionar la referencia de la solicitud con los registros `consulta_oportunidades_lenta` o `consulta_oportunidades_fallida` y sus fases `revision`, `candidatas`, `fichas` y `matching`. Si el servidor no completa la solicitud, revisar también métricas y registros del proceso.

En Azure: correlacionar el momento con App Service → Diagnose and solve problems y las métricas de respuestas, HTTP 5xx, memoria y CPU. Revisar PostgreSQL si la fase SQL domina o hay bloqueos. El acceso del agente a la consola de Azure sigue restringido; esta rama no constituye una verificación en producción.

## Validación ejecutada

- Compilación de API y web aprobadas.
- Lint de API aprobado.
- 291 pruebas unitarias aprobadas en 31 archivos, incluidas recuperación, timeout, no repetición de errores permanentes, respeto a Retry-After, deduplicación, referencias sin datos sensibles, evidencias de matching y cesión de ejecución sin recortar candidatas.
- La autorización por sesión y membresía permanece en los guards existentes.
- No se ejecutaron pruebas de carga contra producción ni solicitudes reales a Mercado Público.
- Falta verificar la experiencia en el navegador de producción después de aprobar y publicar la mitigación.

## Fuentes técnicas

- MDN, Fetch y AbortController: https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API/Using_Fetch
- Microsoft, patrón de reintentos: https://learn.microsoft.com/azure/architecture/patterns/retry
- Microsoft, diagnóstico de rendimiento de App Service: https://learn.microsoft.com/en-us/troubleshoot/azure/app-service/troubleshoot-performance-degradation
- PostgreSQL 17, EXPLAIN: https://www.postgresql.org/docs/17/sql-explain.html
- PostgreSQL 17, estadísticas de actividad: https://www.postgresql.org/docs/17/monitoring-stats.html
