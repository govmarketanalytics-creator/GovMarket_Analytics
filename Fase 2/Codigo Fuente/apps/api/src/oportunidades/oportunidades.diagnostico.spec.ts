import { afterEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { OportunidadesController } from './oportunidades.controller';
import type { OportunidadesService } from './oportunidades.service';
import { consultarOportunidadesSchema } from './dto/consultar-oportunidades.dto';

describe('Diagnóstico de oportunidades sin datos sensibles', () => {
  afterEach(() => vi.restoreAllMocks());
  it('correlaciona el fallo y conserva el error original y las cabeceras', async () => {
    const fallo = Object.assign(new Error('NO-REGISTRAR-SQL-NI-CLAVES'), { driverError: { code: '57014' } });
    const logger = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    const setHeader = vi.fn();
    const controller = new OportunidadesController({ listar: vi.fn().mockRejectedValue(fallo) } as unknown as OportunidadesService);
    await expect(controller.listar('EMPRESA-NO-REGISTRAR', consultarOportunidadesSchema.parse({ alcance: 'recomendadas' }),
      { setHeader } as unknown as Response)).rejects.toBe(fallo);
    const registro = JSON.parse(String(logger.mock.calls[0][0]));
    expect(registro).toMatchObject({ evento: 'consulta_oportunidades_fallida', estado: 500, codigoBd: '57014' });
    expect(setHeader).toHaveBeenCalledWith('X-GMA-Request-Id', registro.referencia);
    expect(setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
    expect(setHeader).toHaveBeenCalledWith('Server-Timing', expect.stringContaining('servicio;dur='));
    expect(JSON.stringify(registro)).not.toMatch(/NO-REGISTRAR/);
  });
  it('conserva el estado de un error de validación', async () => {
    const logger = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    const fallo = new BadRequestException('Perfil inválido');
    const controller = new OportunidadesController({ listar: vi.fn().mockRejectedValue(fallo) } as unknown as OportunidadesService);
    await expect(controller.listar('EMPRESA', consultarOportunidadesSchema.parse({}))).rejects.toBe(fallo);
    expect(JSON.parse(String(logger.mock.calls[0][0]))).toMatchObject({ estado: 400 });
  });
  it('devuelve sin cambios una consulta exitosa', async () => {
    const datos = { datos: [], paginacion: { total: 0 } };
    const controller = new OportunidadesController({ listar: vi.fn().mockResolvedValue(datos) } as unknown as OportunidadesService);
    expect(await controller.listar('EMPRESA', consultarOportunidadesSchema.parse({}))).toBe(datos);
  });
});
