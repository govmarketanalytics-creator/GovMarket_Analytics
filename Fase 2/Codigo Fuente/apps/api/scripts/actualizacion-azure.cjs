'use strict';
const path = require('node:path');
const { createHash } = require('node:crypto');
const api = path.resolve(__dirname, '..');
require('dotenv').config({ path: path.join(api, '.env'), quiet: true });

const objetivo = 'pg-gma-dev-2601.postgres.database.azure.com';
const nombreMigracion = 'AutomatizarActualizacionCatalogo1795568400000';
const modo = process.argv[2];
if (!['--estado', '--migrar'].includes(modo)) {
  console.error('Uso: node apps/api/scripts/actualizacion-azure.cjs --estado|--migrar');
  process.exitCode = 1;
} else if (process.env.DB_HOST !== objetivo || process.env.DB_NAME !== 'govmarket_analytics' || process.env.DB_USERNAME !== 'gma_app') {
  console.error('El destino no coincide con la base de datos de Azure esperada. No se modificó nada.');
  process.exitCode = 1;
} else {
  ejecutar().catch(() => { console.error('No se pudo completar la operación. Comprueba conexión, migraciones y permisos; no se muestran credenciales.'); process.exitCode = 1; });
}

async function ejecutar() {
  if (modo === '--migrar') {
    const ds = require(path.join(api, 'dist/database/data-source.js')).default;
    await ds.initialize();
    const q = ds.createQueryRunner(); let bloqueo = false;
    try {
      await q.connect();
      const [f] = await q.query("SELECT pg_try_advisory_lock(hashtextextended('gma-ingesta-licitaciones', 0)) AS obtenido");
      if (!f.obtenido) throw new Error('Hay otra ingesta activa');
      bloqueo = true;
      const aplicadas = new Set((await q.query('SELECT name FROM migrations')).map((r) => r.name));
      const pendientes = ds.migrations.filter((m) => !aplicadas.has(m.name || m.constructor.name));
      if (pendientes.some((m) => (m.name || m.constructor.name) !== nombreMigracion)) throw new Error('Hay otras migraciones pendientes');
      const ejecutadas = await ds.runMigrations({ transaction: 'all' });
      console.log('MIGRACION_ACTUALIZACION_OK');
      console.log('EJECUTADAS_AHORA:', ejecutadas.length);
    } finally {
      try { if (bloqueo) await q.query("SELECT pg_advisory_unlock(hashtextextended('gma-ingesta-licitaciones', 0))"); }
      finally { try { await q.release(); } finally { await ds.destroy(); } }
    }
  }
  const { Client } = require('pg');
  const e = process.env;
  const c = new Client({ host: e.DB_HOST, port: Number(e.DB_PORT || 5432), user: e.DB_USERNAME,
    password: e.DB_PASSWORD, database: e.DB_NAME, ssl: e.DB_SSL === 'true', connectionTimeoutMillis: 10000 });
  try {
    await c.connect(); await c.query('BEGIN READ ONLY');
    const [destino] = (await c.query('SELECT current_database() AS base, current_user AS usuario, now() AS corte')).rows;
    if (destino.base !== 'govmarket_analytics' || destino.usuario !== 'gma_app') throw new Error('Destino inesperado');
    const hash = createHash('sha256').update(e.MERCADO_PUBLICO_TICKET || '').digest('hex');
    const [tablas] = (await c.query("SELECT to_regclass('public.mercado_publico_control') AS control, to_regclass('public.licitaciones_ingesta_ejecuciones') AS ciclos")).rows;
    const [cobertura] = (await c.query(`SELECT count(*)::int AS vigentes,
      count(detalle_sincronizado_en)::int AS con_detalle,
      count(*) FILTER (WHERE detalle_sincronizado_en IS NULL)::int AS pendientes,
      count(NULLIF(nombre_organismo, ''))::int AS con_comprador,
      count(NULLIF(region_unidad, ''))::int AS con_region,
      count(*) FILTER (WHERE monto_estimado > 0)::int AS con_monto,
      count(*) FILTER (WHERE EXISTS (SELECT 1 FROM licitacion_items i WHERE i.licitacion_id=l.id AND i.codigo_categoria IS NOT NULL))::int AS con_categoria
      FROM licitaciones l WHERE activa_en_listado=true AND codigo_estado=5 AND fecha_cierre >= now()
      AND COALESCE(datos_origen->>'esPrueba', 'false') <> 'true'`)).rows;
    const [consumo] = (await c.query("SELECT count(*)::int AS registradas_24h FROM mercado_publico_solicitudes WHERE ticket_hash=$1 AND solicitado_en > now()-interval '24 hours'", [hash])).rows;
    const control = tablas.control ? (await c.query('SELECT pausado_hasta, proxima_solicitud_en, limitaciones_consecutivas FROM mercado_publico_control WHERE ticket_hash=$1', [hash])).rows[0] || null : 'migración pendiente';
    const ciclos = tablas.ciclos ? (await c.query('SELECT id, iniciada_en, finalizada_en, estado, motivo, proximo_intento_en, resumen FROM licitaciones_ingesta_ejecuciones ORDER BY id DESC LIMIT 5')).rows : 'migración pendiente';
    await c.query('COMMIT');
    console.log(JSON.stringify({ destino, configuracion: {
      automatizacion: e.AUTOMATIZACION_HABILITADA || 'false', consultas: e.MERCADO_PUBLICO_CONSULTAS_HABILITADAS || 'false',
      limite24h: e.MERCADO_PUBLICO_MAX_SOLICITUDES_24H || '6000', loteDia: e.AUTOMATIZACION_LIMITE_POR_CICLO || '25',
      loteNoche: e.AUTOMATIZACION_LIMITE_NOCTURNO || '100', esperaMs: e.MERCADO_PUBLICO_DELAY_MS || '2500',
    }, cobertura, consumo, control, ciclos }, null, 2));
    console.log('ESTADO_ACTUALIZACION_AZURE_OK');
  } finally { await c.end(); }
}
