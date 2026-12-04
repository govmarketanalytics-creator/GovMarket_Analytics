import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { ResultadoIngestaActivas } from '../licitaciones/ingesta-licitaciones.service';

@Injectable()
export class RegistroIngestaService {
  constructor(private readonly ds: DataSource) {}

  async iniciarCiclo(): Promise<string | null> {
    // Una única ejecución por ventana UTC de 30 minutos, incluso si hay varias
    // instancias de App Service o se reinicia la aplicación dentro de la ventana.
    const [r] = await this.ds.query<Array<{ id: string }>>(`INSERT INTO licitaciones_ingesta_ejecuciones (ventana)
      VALUES (date_bin(INTERVAL '30 minutes', clock_timestamp(), '2000-01-01'::timestamptz))
      ON CONFLICT (ventana) DO NOTHING RETURNING id`);
    return r?.id ?? null;
  }

  async finalizar(id: string, resultado: ResultadoIngestaActivas): Promise<void> {
    // Los mensajes de excepciones y las credenciales nunca forman parte del resumen.
    const resumen = {
      consultadoEn: resultado.consultadoEn,
      indexadas: resultado.indexadas,
      nuevas: resultado.creadasEnCatalogo,
      actualizadas: resultado.actualizadasEnCatalogo,
      detallesProcesados: resultado.detallesProcesados,
      detallesCompletados: resultado.detallesCompletados,
      detallesFallidos: resultado.detallesFallidos,
      itemsGuardados: resultado.itemsGuardados,
      cobertura: resultado.cobertura,
    };
    await this.guardar(id, resultado.pausa ? 'pausada' : 'completada', resultado.pausa, resultado.reanudarEn ?? null, resumen);
  }

  async interrumpir(id: string, motivo: string, reanudarEn: Date | null = null): Promise<void> {
    const pausas = ['deshabilitado', 'ocupado', 'presupuesto', 'limitacion_remota'];
    await this.guardar(id, pausas.includes(motivo) ? 'pausada' : 'fallida', motivo, reanudarEn, {});
  }

  private async guardar(id: string, estado: string, motivo: string | null, reanudarEn: Date | string | null, resumen: object) {
    await this.ds.query(`UPDATE licitaciones_ingesta_ejecuciones SET finalizada_en = clock_timestamp(),
      estado = $2, motivo = $3, proximo_intento_en = $4, resumen = $5::jsonb WHERE id = $1`,
    [id, estado, motivo, reanudarEn, JSON.stringify(resumen)]);
  }
}
