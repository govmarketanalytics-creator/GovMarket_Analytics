import { Controller, Get, HttpException, Logger, Param, Query, Req, Res, UseGuards } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { RequestConUsuario } from '../auth/interfaces/jwt-payload.interface';
import { MembresiaEmpresaGuard } from '../membresias/guards/membresia-empresa.guard';
import { consultarOportunidadesSchema } from './dto/consultar-oportunidades.dto';
import type { ConsultarOportunidadesDto } from './dto/consultar-oportunidades.dto';
import { OportunidadesService } from './oportunidades.service';
import { MedicionOportunidades } from './cache-consultas';

@Controller('empresas/:empresaId/oportunidades')
@UseGuards(JwtAuthGuard, MembresiaEmpresaGuard)
export class OportunidadesController {
  private readonly logger = new Logger(OportunidadesController.name);

  constructor(private readonly oportunidadesService: OportunidadesService) {}

  @Get()
  async listar(
    @Param('empresaId') empresaId: string,
    @Query({ schema: consultarOportunidadesSchema })
    filtros: ConsultarOportunidadesDto,
    @Res({ passthrough: true }) respuesta?: Response,
  ) {
    const referencia = randomUUID();
    const inicio = performance.now();
    const tiempos = new MedicionOportunidades();
    respuesta?.setHeader('X-GMA-Request-Id', referencia);
    respuesta?.setHeader('Cache-Control', 'private, no-store');
    try {
      const datos = await tiempos.medir('servicio', () => this.oportunidadesService.listar(empresaId, filtros, tiempos));
      if (performance.now() - inicio >= 5000) this.logger.warn(JSON.stringify({
        evento: 'consulta_oportunidades_lenta', referencia, alcance: filtros.alcance,
        ms: Math.round(performance.now() - inicio), fases: tiempos.cabecera(),
      }));
      return datos;
    } catch (error: unknown) {
      const codigo = (error as { driverError?: { code?: unknown }; code?: unknown } | null)?.driverError?.code
        ?? (error as { code?: unknown } | null)?.code;
      this.logger.error(JSON.stringify({
        evento: 'consulta_oportunidades_fallida', referencia, alcance: filtros.alcance,
        estado: error instanceof HttpException ? error.getStatus() : 500,
        codigoBd: typeof codigo === 'string' && /^[A-Z0-9_]{1,32}$/.test(codigo) ? codigo : undefined,
        ms: Math.round(performance.now() - inicio), fases: tiempos.cabecera(),
      }));
      throw error;
    } finally { respuesta?.setHeader('Server-Timing', tiempos.cabecera()); }
  }

  @Get('filtros')
  listarFiltros(@Param('empresaId') _empresaId: string,
    @Query({ schema: consultarOportunidadesSchema }) filtros: ConsultarOportunidadesDto) {
    return this.oportunidadesService.listarFiltros(filtros.soloVigentes);
  }

  @Get('dashboard/resumen')
  obtenerResumenDashboard(@Param('empresaId') empresaId: string) {
    return this.oportunidadesService.obtenerResumenDashboard(empresaId);
  }

  @Get(':codigoExterno')
  obtenerDetalle(
    @Param('empresaId') empresaId: string,
    @Param('codigoExterno') codigoExterno: string,
    @Req() request: RequestConUsuario,
  ) {
    return this.oportunidadesService.obtenerDetalle(
      empresaId,
      codigoExterno,
      request.user.esSuperadministrador,
    );
  }
}
