import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { DataSource } from 'typeorm';

export class ConsultasMercadoPausadas extends ServiceUnavailableException {
  constructor(
    public readonly motivo: 'deshabilitado' | 'presupuesto' | 'ocupado' | 'limitacion_remota',
    public readonly reanudarEn: Date | null = null,
  ) {
    super(`Extracción pausada: ${motivo}. No se enviarán más solicitudes en este ciclo.`);
  }
}

@Injectable()
export class ControlConsultasService {
  constructor(private readonly ds: DataSource, private readonly config: ConfigService) {}

  private get hashTicket() {
    return createHash('sha256').update(this.config.getOrThrow<string>('MERCADO_PUBLICO_TICKET')).digest('hex');
  }

  comprobarHabilitada(): void {
    if (!this.config.getOrThrow<boolean>('MERCADO_PUBLICO_CONSULTAS_HABILITADAS')) {
      throw new ConsultasMercadoPausadas('deshabilitado');
    }
  }

  async consultarPresupuesto() {
    const limite = this.config.getOrThrow<number>('MERCADO_PUBLICO_MAX_SOLICITUDES_24H');
    const [fila] = await this.ds.query<Array<{ usadas: number }>>(`SELECT COUNT(*)::int AS usadas
      FROM mercado_publico_solicitudes WHERE ticket_hash = $1
      AND solicitado_en > now() - INTERVAL '24 hours'`, [this.hashTicket]);
    return { limite, utilizadas: fila.usadas, disponibles: Math.max(0, limite - fila.usadas) };
  }

  // Reserva ANTES de cada intento HTTP. Un fallo o un cierre abrupto no devuelve
  // la reserva: la fuente puede haber recibido y contabilizado esa solicitud.
  async reservarSolicitud(): Promise<void> {
    this.comprobarHabilitada();
    const hash = this.hashTicket;
    const limite = this.config.getOrThrow<number>('MERCADO_PUBLICO_MAX_SOLICITUDES_24H');
    const intervalo = this.config.getOrThrow<number>('MERCADO_PUBLICO_DELAY_MS');
    for (;;) {
      const espera = await this.ds.transaction(async (m) => {
        await m.query("SELECT pg_advisory_xact_lock(hashtextextended('gma-cuota:' || $1, 0))", [hash]);
        await m.query('INSERT INTO mercado_publico_control (ticket_hash) VALUES ($1) ON CONFLICT DO NOTHING', [hash]);
        const [control] = await m.query<Array<{ pausado_hasta: Date; proxima_solicitud_en: Date; ahora: Date }>>(
          'SELECT pausado_hasta, proxima_solicitud_en, clock_timestamp() AS ahora FROM mercado_publico_control WHERE ticket_hash = $1 FOR UPDATE', [hash]);
        if (control.pausado_hasta > control.ahora) {
          throw new ConsultasMercadoPausadas('limitacion_remota', control.pausado_hasta);
        }
        const [f] = await m.query<Array<{ usadas: number; primera: Date | null }>>(`SELECT COUNT(*)::int AS usadas,
          MIN(solicitado_en) AS primera FROM mercado_publico_solicitudes WHERE ticket_hash = $1
          AND solicitado_en > clock_timestamp() - INTERVAL '24 hours'`, [hash]);
        if (f.usadas >= limite) {
          throw new ConsultasMercadoPausadas('presupuesto', f.primera ? new Date(f.primera.getTime() + 86400000) : null);
        }
        const pendiente = control.proxima_solicitud_en.getTime() - control.ahora.getTime();
        if (pendiente > 0) return pendiente;
        await m.query('INSERT INTO mercado_publico_solicitudes (ticket_hash) VALUES ($1)', [hash]);
        await m.query(`UPDATE mercado_publico_control SET proxima_solicitud_en = clock_timestamp() + $2 * INTERVAL '1 millisecond'
          WHERE ticket_hash = $1`, [hash, intervalo]);
        return 0;
      });
      if (espera === 0) return;
      // La espera no mantiene una transacción abierta ni consume una reserva.
      await new Promise((resolve) => setTimeout(resolve, espera));
      this.comprobarHabilitada();
    }
  }

  async registrarLimitacionRemota(retryAfter: string | null): Promise<Date> {
    const hash = this.hashTicket;
    const base = this.config.getOrThrow<number>('MERCADO_PUBLICO_PAUSA_429_MINUTOS') * 60000;
    const ahora = Date.now();
    const segundos = retryAfter?.trim() ? Number(retryAfter) : NaN;
    const indicado = Number.isFinite(segundos) && segundos >= 0
      ? ahora + segundos * 1000
      : retryAfter ? Date.parse(retryAfter) : NaN;
    // PostgreSQL admite fechas lejanas; descarta solo un encabezado no representable.
    const fechaIndicada = Number.isFinite(indicado) && Number.isFinite(new Date(indicado).getTime()) ? indicado : ahora;
    return this.ds.transaction(async (m) => {
      await m.query("SELECT pg_advisory_xact_lock(hashtextextended('gma-cuota:' || $1, 0))", [hash]);
      await m.query('INSERT INTO mercado_publico_control (ticket_hash) VALUES ($1) ON CONFLICT DO NOTHING', [hash]);
      const [f] = await m.query<Array<{ limitaciones_consecutivas: number }>>(
        'SELECT limitaciones_consecutivas FROM mercado_publico_control WHERE ticket_hash = $1 FOR UPDATE', [hash]);
      const espera = Math.min(86400000, base * 2 ** Math.min(f.limitaciones_consecutivas, 10));
      const hasta = new Date(Math.max(fechaIndicada, ahora + espera));
      const [guardado] = await m.query<Array<{ pausado_hasta: Date }>>(`UPDATE mercado_publico_control
        SET pausado_hasta = GREATEST(pausado_hasta, $2::timestamptz),
          limitaciones_consecutivas = LEAST(30, limitaciones_consecutivas + 1)
        WHERE ticket_hash = $1 RETURNING pausado_hasta`, [hash, hasta]);
      return guardado.pausado_hasta;
    });
  }

  async registrarExito(): Promise<void> {
    await this.ds.query(`UPDATE mercado_publico_control SET limitaciones_consecutivas = 0
      WHERE ticket_hash = $1 AND limitaciones_consecutivas > 0 AND pausado_hasta <= clock_timestamp()`, [this.hashTicket]);
  }

  async conBloqueo<T>(trabajo: () => Promise<T>): Promise<T> {
    this.comprobarHabilitada();
    const q = this.ds.createQueryRunner();
    let bloqueado = false;
    try {
      await q.connect();
      const [f] = await q.query(
        "SELECT pg_try_advisory_lock(hashtextextended('gma-ingesta-licitaciones', 0)) AS obtenido") as Array<{ obtenido: boolean }>;
      bloqueado = f.obtenido;
      if (!bloqueado) throw new ConsultasMercadoPausadas('ocupado');
      return await trabajo();
    } finally {
      try {
        if (bloqueado) await q.query("SELECT pg_advisory_unlock(hashtextextended('gma-ingesta-licitaciones', 0))");
      } finally { await q.release(); }
    }
  }
}
