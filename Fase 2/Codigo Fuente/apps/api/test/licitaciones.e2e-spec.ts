import { Test, type TestingModule } from '@nestjs/testing';
import { vi } from 'vitest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { MercadoPublicoService } from '../src/integraciones/mercado-publico/mercado-publico.service';
import { LicitacionListadoDia } from '../src/licitaciones/entities/licitacion-listado-dia.entity';
import { Licitacion } from '../src/licitaciones/entities/licitacion.entity';
import { LicitacionesService } from '../src/licitaciones/licitaciones.service';

describe('Sincronización de licitaciones (e2e)', () => {
  let modulo: TestingModule;
  let dataSource: DataSource;
  let licitacionesService: LicitacionesService;

  const consultarDetalleMock = vi.fn();

  beforeAll(async () => {
    modulo = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(MercadoPublicoService)
      .useValue({
        obtenerLicitacionPorCodigo: consultarDetalleMock,
      })
      .compile();

    dataSource = modulo.get(DataSource);
    licitacionesService = modulo.get(LicitacionesService);
  });

  afterAll(async () => {
    await modulo.close();
  });

  it('crea y actualiza una licitación sin duplicarla', async () => {
    const codigo = `9999-${Date.now()}-L126`;
    const licitacionesRepository = dataSource.getRepository(Licitacion);

    const crearRespuesta = (
      nombre: string,
      items: Record<string, unknown>[],
    ) => ({
      Cantidad: 1,
      FechaCreacion: '2026-09-10T12:00:00',
      Version: 'v1',
      Listado: [
        {
          CodigoExterno: codigo,
          Nombre: nombre,
          Descripcion: 'Servicios tecnológicos para pruebas',
          CodigoEstado: 5,
          Estado: 'Publicada',
          CodigoTipo: 'LE',
          Tipo: 'Licitación Pública',
          Moneda: 'CLP',
          MontoEstimado: 2500000,
          CantidadReclamos: 0,
          FechaCierre: '2026-09-30T15:00:00-03:00',
          Fechas: {
            FechaPublicacion: '2026-09-10T10:00:00-03:00',
            FechaCierre: '2026-09-30T15:00:00-03:00',
          },
          Comprador: {
            CodigoOrganismo: 'ORG-PRUEBA',
            NombreOrganismo: 'Organismo de Prueba',
            CodigoUnidad: 'UNIDAD-PRUEBA',
            NombreUnidad: 'Unidad de Tecnología',
            ComunaUnidad: 'Santiago',
            RegionUnidad: 'Región Metropolitana',
          },
          Items: {
            Cantidad: items.length,
            Listado: items,
          },
        },
      ],
    });

    try {
      consultarDetalleMock.mockResolvedValueOnce(
        crearRespuesta('Licitación tecnológica inicial', [
          {
            Correlativo: 1,
            CodigoProducto: 'PROD-1',
            CodigoCategoria: 'CAT-1',
            Categoria: 'Tecnología',
            NombreProducto: 'Servicio de desarrollo',
            Descripcion: 'Desarrollo de software',
            UnidadMedida: 'Unidad',
            Cantidad: 1,
          },
          {
            Correlativo: 2,
            CodigoProducto: 'PROD-2',
            CodigoCategoria: 'CAT-2',
            Categoria: 'Infraestructura',
            NombreProducto: 'Servidor',
            Descripcion: 'Servidor para procesamiento',
            UnidadMedida: 'Unidad',
            Cantidad: 2,
          },
        ]),
      );

      const primeraSincronizacion =
        await licitacionesService.sincronizarPorCodigo(codigo);

      expect(primeraSincronizacion.creada).toBe(true);
      expect(primeraSincronizacion.itemsGuardados).toBe(2);

      consultarDetalleMock.mockResolvedValueOnce(
        crearRespuesta('Licitación tecnológica actualizada', [
          {
            Correlativo: 1,
            CodigoProducto: 'PROD-1',
            CodigoCategoria: 'CAT-1',
            Categoria: 'Tecnología',
            NombreProducto: 'Servicio de desarrollo actualizado',
            Descripcion: 'Desarrollo y mantenimiento de software',
            UnidadMedida: 'Unidad',
            Cantidad: 3,
          },
        ]),
      );

      const segundaSincronizacion =
        await licitacionesService.sincronizarPorCodigo(codigo);

      expect(segundaSincronizacion.creada).toBe(false);
      expect(segundaSincronizacion.itemsGuardados).toBe(1);

      const registros = await licitacionesRepository.find({
        where: {
          codigoExterno: codigo,
        },
        relations: {
          items: true,
        },
      });

      expect(registros).toHaveLength(1);
      expect(registros[0].nombre).toBe('Licitación tecnológica actualizada');
      expect(registros[0].items).toHaveLength(1);
      expect(registros[0].items[0].correlativo).toBe(1);
      expect(registros[0].items[0].cantidad).toBe('3.0000');
      expect(registros[0].datosOrigen).toBeTypeOf('object');
    } finally {
      await licitacionesRepository.delete({
        codigoExterno: codigo,
      });
    }
  });

  it('conserva los ítems cuando Mercado Público repite el correlativo', async () => {
    const codigo = `9998-${Date.now()}-L126`;
    const licitacionesRepository = dataSource.getRepository(Licitacion);

    consultarDetalleMock.mockResolvedValueOnce({
      Cantidad: 1,
      FechaCreacion: '2026-10-16T12:00:00',
      Version: 'v1',
      Listado: [
        {
          CodigoExterno: codigo,
          Nombre: 'Licitación con correlativos repetidos',
          Descripcion: 'Caso real entregado por Mercado Público',
          CodigoEstado: 5,
          Estado: 'Publicada',
          CodigoTipo: 'LE',
          Tipo: 'Licitación Pública',
          Moneda: 'CLP',
          MontoEstimado: 1000000,
          CantidadReclamos: 0,
          FechaCierre: '2026-10-30T15:00:00-03:00',
          Fechas: {
            FechaPublicacion: '2026-10-16T10:00:00-03:00',
            FechaCierre: '2026-10-30T15:00:00-03:00',
          },
          Comprador: {
            CodigoOrganismo: 'ORG-REPETIDO',
            NombreOrganismo: 'Organismo de Prueba',
            CodigoUnidad: 'UNIDAD-REPETIDA',
            NombreUnidad: 'Unidad de Compras',
            ComunaUnidad: 'Santiago',
            RegionUnidad: 'Región Metropolitana',
          },
          Items: {
            Cantidad: 2,
            Listado: [
              {
                Correlativo: 1,
                CodigoProducto: 'PROD-A',
                NombreProducto: 'Producto A',
                Cantidad: 1,
              },
              {
                Correlativo: 1,
                CodigoProducto: 'PROD-B',
                NombreProducto: 'Producto B',
                Cantidad: 2,
              },
            ],
          },
        },
      ],
    });

    try {
      const resultado = await licitacionesService.sincronizarPorCodigo(codigo);

      expect(resultado.itemsGuardados).toBe(2);

      const registro = await licitacionesRepository.findOneOrFail({
        where: { codigoExterno: codigo },
        relations: { items: true },
      });

      expect(registro.items).toHaveLength(2);
      expect(registro.items.map((item) => item.correlativo)).toEqual([1, 1]);
      expect(registro.items.map((item) => item.codigoProducto).sort()).toEqual([
        'PROD-A',
        'PROD-B',
      ]);
    } finally {
      await licitacionesRepository.delete({ codigoExterno: codigo });
    }
  });

  it('conserva la relación entre la fecha consultada y cada licitación', async () => {
    const codigo = `9997-${Date.now()}-L126`;
    const fechaListado = '2026-10-16';
    const licitacionesRepository = dataSource.getRepository(Licitacion);
    const listadosRepository = dataSource.getRepository(LicitacionListadoDia);

    try {
      const resultado = await licitacionesService.indexarListadoFecha(
        [
          {
            CodigoExterno: codigo,
            Nombre: 'Licitación registrada en el listado diario',
            CodigoEstado: 8,
            Estado: 'Adjudicada',
            FechaCierre: '2026-09-30T15:00:00-03:00',
          },
        ],
        new Date('2026-10-16T15:00:00Z'),
        new Date('2026-10-16T18:00:00Z'),
      );

      expect(resultado.indexadas).toBe(1);

      const licitacion = await licitacionesRepository.findOneByOrFail({
        codigoExterno: codigo,
      });
      const listado = await listadosRepository.findOneByOrFail({
        fecha: fechaListado,
        licitacionId: licitacion.id,
      });

      expect(listado.codigoEstado).toBe(8);
      expect(listado.estado).toBe('Adjudicada');
    } finally {
      const licitacion = await licitacionesRepository.findOneBy({
        codigoExterno: codigo,
      });
      if (licitacion) await licitacionesRepository.remove(licitacion);
    }
  });
});
