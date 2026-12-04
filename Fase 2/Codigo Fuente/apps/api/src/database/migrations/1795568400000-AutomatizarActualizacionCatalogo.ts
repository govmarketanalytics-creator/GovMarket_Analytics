import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AutomatizarActualizacionCatalogo1795568400000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE mercado_publico_control (
      ticket_hash varchar(64) PRIMARY KEY,
      pausado_hasta timestamptz NOT NULL DEFAULT 'epoch',
      proxima_solicitud_en timestamptz NOT NULL DEFAULT 'epoch',
      limitaciones_consecutivas integer NOT NULL DEFAULT 0
        CHECK (limitaciones_consecutivas >= 0)
    )`);
    await q.query(`CREATE TABLE licitaciones_ingesta_ejecuciones (
      id bigserial PRIMARY KEY,
      ventana timestamptz NOT NULL UNIQUE,
      iniciada_en timestamptz NOT NULL DEFAULT now(),
      finalizada_en timestamptz,
      estado varchar(20) NOT NULL DEFAULT 'en_curso'
        CHECK (estado IN ('en_curso', 'completada', 'pausada', 'fallida')),
      motivo varchar(40),
      proximo_intento_en timestamptz,
      resumen jsonb NOT NULL DEFAULT '{}'::jsonb
    )`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query('DROP TABLE licitaciones_ingesta_ejecuciones');
    await q.query('DROP TABLE mercado_publico_control');
  }
}
