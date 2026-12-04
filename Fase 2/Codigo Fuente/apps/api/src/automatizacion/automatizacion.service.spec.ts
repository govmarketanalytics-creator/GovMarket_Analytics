import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AlertasService } from '../alertas/alertas.service';
import type { IngestaLicitacionesService } from '../licitaciones/ingesta-licitaciones.service';
import type { NotificacionesService } from '../notificaciones/notificaciones.service';
import type { PerfilEmpresa } from '../perfiles-empresa/entities/perfil-empresa.entity';
import type { PlanesEmpresaService } from '../planes-empresa/planes-empresa.service';
import { AutomatizacionService } from './automatizacion.service';
import type { RegistroIngestaService } from './registro-ingesta.service';
import { ConsultasMercadoPausadas } from '../integraciones/mercado-publico/control-consultas.service';

function crearServicio(habilitada: boolean, limiteNoche = 5) {
  const configService = {
    getOrThrow: vi.fn((clave: string) => {
      if (clave === 'AUTOMATIZACION_HABILITADA') {
        return habilitada;
      }

      if (clave === 'AUTOMATIZACION_LIMITE_POR_CICLO') {
        return 5;
      }
      if (clave === 'AUTOMATIZACION_LIMITE_NOCTURNO') return limiteNoche;

      throw new Error(`Configuración inesperada: ${clave}`);
    }),
  };

  const ingesta = {
    confirmarNotificacionesNuevas: vi.fn().mockResolvedValue(undefined),
    sincronizarActivas: vi.fn().mockResolvedValue({
      consultadoEn: '2026-09-21T12:00:00.000Z',
      informadasPorApi: 2,
      indexadas: 2,
      creadasEnCatalogo: 2,
      actualizadasEnCatalogo: 0,
      conCierreFuturo: 2,
      conCierreVencido: 0,
      limiteDetalles: 20,
      detallesProcesados: 2,
      detallesCompletados: 2,
      detallesFallidos: 0,
      itemsGuardados: 3,
      codigosDetallesCompletados: ['3000-1-LE26', '3000-2-LP26'],
      codigosNuevosParaNotificar: ['3000-1-LE26', '3000-2-LP26'],
      errores: [],
    }),
  };

  const alertas = {
    generar: vi.fn().mockResolvedValue({ creadas: 1 }),
  };

  const notificaciones = {
    generarParaCodigosNuevos: vi
      .fn()
      .mockResolvedValue({ procesadas: 4, creadas: 2 }),
  };

  const perfiles = {
    find: vi
      .fn()
      .mockResolvedValue([
        { empresaId: 'empresa-a' },
        { empresaId: 'empresa-b' },
      ]),
  };

  const planes = {
    listarEmpresasPremiumVigentes: vi
      .fn()
      .mockResolvedValue(['empresa-a', 'empresa-b']),
  };

  const registro = {
    iniciarCiclo: vi.fn().mockResolvedValue('123'),
    finalizar: vi.fn().mockResolvedValue(undefined),
    interrumpir: vi.fn().mockResolvedValue(undefined),
  };
  const servicio = new AutomatizacionService(
    configService as unknown as ConfigService,
    ingesta as unknown as IngestaLicitacionesService,
    alertas as unknown as AlertasService,
    notificaciones as unknown as NotificacionesService,
    perfiles as unknown as Repository<PerfilEmpresa>,
    planes as unknown as PlanesEmpresaService,
    registro as unknown as RegistroIngestaService,
  );

  return { servicio, ingesta, alertas, notificaciones, perfiles, planes, registro };
}

describe('AutomatizacionService', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('no consulta Mercado Público cuando está deshabilitada', async () => {
    const { servicio, ingesta, alertas, perfiles } = crearServicio(false);

    await servicio.sincronizarYGenerarAlertas();

    expect(ingesta.sincronizarActivas).not.toHaveBeenCalled();
    expect(perfiles.find).not.toHaveBeenCalled();
    expect(alertas.generar).not.toHaveBeenCalled();
  });

  it('sincroniza con el límite configurado y genera alertas por empresa', async () => {
    const { servicio, ingesta, alertas, notificaciones, perfiles } =
      crearServicio(true);

    await servicio.sincronizarYGenerarAlertas();

    expect(ingesta.sincronizarActivas).toHaveBeenCalledWith(5);
    expect(notificaciones.generarParaCodigosNuevos).toHaveBeenCalledWith([
      '3000-1-LE26',
      '3000-2-LP26',
    ]);
    expect(perfiles.find).toHaveBeenCalledWith({
      select: { empresaId: true },
      where: { activo: true },
    });
    expect(alertas.generar).toHaveBeenNthCalledWith(1, 'empresa-a');
    expect(alertas.generar).toHaveBeenNthCalledWith(2, 'empresa-b');
  });

  it('continúa con las demás empresas si una falla', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    const { servicio, alertas } = crearServicio(true);
    alertas.generar.mockRejectedValueOnce(new Error('Error de prueba'));

    await servicio.sincronizarYGenerarAlertas();

    expect(alertas.generar).toHaveBeenCalledTimes(2);
    expect(alertas.generar).toHaveBeenNthCalledWith(2, 'empresa-b');
  });

  it('omite la generación de alertas para empresas con plan gratuito', async () => {
    const { servicio, alertas, planes } = crearServicio(true);
    planes.listarEmpresasPremiumVigentes.mockResolvedValue(['empresa-a']);

    await servicio.sincronizarYGenerarAlertas();

    expect(alertas.generar).toHaveBeenCalledTimes(1);
    expect(alertas.generar).toHaveBeenCalledWith('empresa-a');
  });

  it('no genera alertas si falla la ingesta inicial', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    const { servicio, ingesta, alertas, perfiles } = crearServicio(true);
    ingesta.sincronizarActivas.mockRejectedValueOnce(
      new Error('Error de prueba'),
    );

    await servicio.sincronizarYGenerarAlertas();

    expect(perfiles.find).not.toHaveBeenCalled();
    expect(alertas.generar).not.toHaveBeenCalled();
  });

  it('un error de notificacion conserva la salida pendiente para el siguiente ciclo', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const p = crearServicio(true); p.notificaciones.generarParaCodigosNuevos.mockRejectedValue(new Error('fallo controlado'));
    await p.servicio.sincronizarYGenerarAlertas();
    expect(p.ingesta.confirmarNotificacionesNuevas).not.toHaveBeenCalled();
    expect(p.alertas.generar).toHaveBeenCalled();
  });

  it('confirma la salida solo despues de generar las notificaciones', async () => {
    const p = crearServicio(true); await p.servicio.sincronizarYGenerarAlertas();
    expect(p.ingesta.confirmarNotificacionesNuevas).toHaveBeenCalledWith(['3000-1-LE26', '3000-2-LP26']);
    expect(p.notificaciones.generarParaCodigosNuevos.mock.invocationCallOrder[0]).toBeLessThan(p.ingesta.confirmarNotificacionesNuevas.mock.invocationCallOrder[0]);
  });

  it.each([
    ['2026-11-25T00:59:00Z', 5], // 21:59 Chile: lote de día
    ['2026-11-25T01:00:00Z', 12], // 22:00 Chile
    ['2026-11-25T09:59:00Z', 12], // 06:59 Chile
    ['2026-11-25T10:00:00Z', 5], // 07:00 Chile
    ['2026-07-25T02:00:00Z', 12], // 22:00 invierno Chile
  ])('elige el lote según la hora chilena en %s', async (fecha, limite) => {
    vi.useFakeTimers(); vi.setSystemTime(new Date(fecha));
    const p = crearServicio(true, 12);
    await p.servicio.sincronizarYGenerarAlertas();
    expect(p.ingesta.sincronizarActivas).toHaveBeenCalledWith(limite);
    expect(p.registro.finalizar).toHaveBeenCalledWith('123', expect.anything());
  });

  it('otra instancia que reclamó la ventana impide volver a descargar el catálogo', async () => {
    const p = crearServicio(true); p.registro.iniciarCiclo.mockResolvedValue(null);
    await p.servicio.sincronizarYGenerarAlertas();
    expect(p.ingesta.sincronizarActivas).not.toHaveBeenCalled();
    expect(p.alertas.generar).not.toHaveBeenCalled();
  });

  it('si falta la migración de control no hace solicitudes sin registro', async () => {
    const p = crearServicio(true); p.registro.iniciarCiclo.mockRejectedValue(new Error('tabla ausente'));
    await p.servicio.sincronizarYGenerarAlertas();
    expect(p.ingesta.sincronizarActivas).not.toHaveBeenCalled();
  });

  it('registra el 429 y su fecha de reanudación sin generar alertas de una ingesta ausente', async () => {
    const p = crearServicio(true); const hasta = new Date('2026-11-25T02:00:00Z');
    p.ingesta.sincronizarActivas.mockRejectedValue(new ConsultasMercadoPausadas('limitacion_remota', hasta));
    await p.servicio.sincronizarYGenerarAlertas();
    expect(p.registro.interrumpir).toHaveBeenCalledWith('123', 'limitacion_remota', hasta);
    expect(p.perfiles.find).not.toHaveBeenCalled();
  });
});
