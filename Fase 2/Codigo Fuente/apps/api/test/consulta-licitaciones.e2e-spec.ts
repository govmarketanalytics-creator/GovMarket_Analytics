import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';

describe('Consulta de licitaciones almacenadas (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let token: string;

  const identificador = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const codigoA = `9900-${identificador}-L126`;
  const codigoB = `9901-${identificador}-L126`;
  const codigoOrganismo = `ORG-E2E-${identificador}`;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();

    dataSource = app.get(DataSource);

    const jwtService = app.get(JwtService);

    token = await jwtService.signAsync({
      sub: '00000000-0000-4000-8000-000000000040',
      email: 'consulta-licitaciones-e2e@example.com',
      esSuperadministrador: false,
    });

    const [licitacionA] = (await dataSource.query(
      `
        INSERT INTO licitaciones (
          codigo_externo,
          nombre,
          descripcion,
          codigo_estado,
          estado,
          fecha_publicacion,
          fecha_cierre,
          codigo_organismo,
          nombre_organismo,
          region_unidad,
          datos_origen
        )
        VALUES (
          $1,
          $2,
          $3,
          $4,
          $5,
          $6,
          $7,
          $8,
          $9,
          $10,
          $11::jsonb
        )
        RETURNING id
      `,
      [
        codigoA,
        'Servicio de observabilidad y monitoreo E2E',
        'Servicio temporal creado para probar consultas',
        5,
        'Publicada',
        '2026-09-10T12:00:00.000Z',
        '2026-09-25T15:00:00.000Z',
        codigoOrganismo,
        'Organismo de Pruebas E2E',
        'Region Metropolitana',
        JSON.stringify({
          secretoDePrueba: 'este contenido no debe exponerse',
        }),
      ],
    )) as Array<{ id: string }>;

    await dataSource.query(
      `
        INSERT INTO licitacion_items (
          licitacion_id,
          correlativo,
          codigo_producto,
          codigo_categoria,
          categoria,
          nombre_producto,
          descripcion,
          unidad_medida,
          cantidad
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      `,
      [
        licitacionA.id,
        1,
        'PROD-E2E-01',
        'CAT-E2E-01',
        'Servicios TI',
        'Plataforma de observabilidad',
        'Monitoreo de infraestructura y aplicaciones',
        'Unidad',
        1,
      ],
    );

    await dataSource.query(
      `
        INSERT INTO licitaciones (
          codigo_externo,
          nombre,
          descripcion,
          codigo_estado,
          estado,
          fecha_publicacion,
          fecha_cierre,
          codigo_organismo,
          nombre_organismo,
          region_unidad,
          datos_origen
        )
        VALUES (
          $1,
          $2,
          $3,
          $4,
          $5,
          $6,
          $7,
          $8,
          $9,
          $10,
          $11::jsonb
        )
      `,
      [
        codigoB,
        'Adquisicion de equipamiento computacional E2E',
        'Segunda licitacion temporal para probar paginacion',
        6,
        'Cerrada',
        '2026-09-08T12:00:00.000Z',
        '2026-09-20T15:00:00.000Z',
        codigoOrganismo,
        'Organismo de Pruebas E2E',
        'Region de Valparaiso',
        JSON.stringify({
          secretoDePrueba: 'tampoco debe exponerse',
        }),
      ],
    );
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      await dataSource.query(
        `
          DELETE FROM licitaciones
          WHERE codigo_externo = ANY($1::varchar[])
        `,
        [[codigoA, codigoB]],
      );
    }

    await app?.close();
  });

  it('/licitaciones (GET) exige autenticacion', async () => {
    await request(app.getHttpServer()).get('/api/v1/licitaciones').expect(401);
  });

  it('/licitaciones (GET) permite buscar y no expone datosOrigen', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/licitaciones')
      .set('Authorization', `Bearer ${token}`)
      .query({
        texto: 'observabilidad',
        pagina: 1,
        limite: 10,
      })
      .expect(200);

    expect(response.body.datos).toEqual(expect.any(Array));
    expect(response.body.paginacion).toMatchObject({
      pagina: 1,
      limite: 10,
    });

    const resultado = response.body.datos.find(
      (licitacion: { codigoExterno: string }) =>
        licitacion.codigoExterno === codigoA,
    );

    expect(resultado).toBeDefined();
    expect(resultado).not.toHaveProperty('datosOrigen');
  });

  it('/licitaciones (GET) aplica filtros y paginacion', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/licitaciones')
      .set('Authorization', `Bearer ${token}`)
      .query({
        codigoOrganismo,
        publicadaDesde: '2026-09-01',
        publicadaHasta: '2026-09-15',
        pagina: 1,
        limite: 1,
      })
      .expect(200);

    expect(response.body.datos).toHaveLength(1);
    expect(response.body.paginacion.pagina).toBe(1);
    expect(response.body.paginacion.limite).toBe(1);
    expect(response.body.paginacion.total).toBeGreaterThanOrEqual(2);
    expect(response.body.paginacion.totalPaginas).toBeGreaterThanOrEqual(2);
  });

  it('/licitaciones (GET) rechaza un rango de fechas invertido', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/licitaciones')
      .set('Authorization', `Bearer ${token}`)
      .query({
        publicadaDesde: '2026-09-20',
        publicadaHasta: '2026-09-01',
      })
      .expect(400);
  });

  it('/licitaciones/:codigoExterno (GET) entrega el detalle y sus items', async () => {
    const response = await request(app.getHttpServer())
      .get(`/api/v1/licitaciones/${codigoA}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    expect(response.body.codigoExterno).toBe(codigoA);
    expect(response.body.items).toEqual(expect.any(Array));
    expect(response.body.items).toHaveLength(1);
    expect(response.body.items[0]).toMatchObject({
      correlativo: 1,
      codigoProducto: 'PROD-E2E-01',
      nombreProducto: 'Plataforma de observabilidad',
    });

    expect(response.body).not.toHaveProperty('datosOrigen');
  });

  it('/licitaciones/:codigoExterno (GET) responde 404 si no existe', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/licitaciones/9999-999999-L126')
      .set('Authorization', `Bearer ${token}`)
      .expect(404);
  });
});
