import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';

function calcularDigitoVerificador(cuerpo: string): string {
  let suma = 0;
  let multiplicador = 2;

  for (let posicion = cuerpo.length - 1; posicion >= 0; posicion -= 1) {
    suma += Number(cuerpo[posicion]) * multiplicador;
    multiplicador = multiplicador === 7 ? 2 : multiplicador + 1;
  }

  const resultado = 11 - (suma % 11);

  return resultado === 11 ? '0' : resultado === 10 ? 'K' : String(resultado);
}

function construirRut(cuerpo: number): string {
  const cuerpoTexto = String(cuerpo);

  return `${cuerpoTexto}-${calcularDigitoVerificador(cuerpoTexto)}`;
}

describe.sequential('Alertas de oportunidades por empresa (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let empresaAId: string;
  let empresaBId: string;
  let administradorId: string;
  let analistaAId: string;
  let analistaBId: string;
  let tokenAdministrador: string;
  let tokenAnalistaA: string;
  let tokenAnalistaB: string;
  let alertaId: string;

  const licitacionIds: string[] = [];
  const identificador = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const cuerpoRutBase = 50000000 + Math.floor(Math.random() * 8_000_000);

  const palabraClave = `alerta-e2e-${identificador}`;
  const codigoCategoria = `CAT-ALERTA-${identificador}`;
  const codigoCoincidente = `9700-${identificador}-L126`;
  const codigoBajoUmbral = `9701-${identificador}-L126`;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();

    dataSource = app.get(DataSource);
    const jwtService = app.get(JwtService);

    const [empresaA] = (await dataSource.query(
      `
        INSERT INTO empresas (rut, razon_social)
        VALUES ($1, $2)
        RETURNING id
      `,
      [construirRut(cuerpoRutBase), 'Empresa Alertas A SpA'],
    )) as Array<{ id: string }>;

    empresaAId = empresaA.id;

    await dataSource.query(
      `INSERT INTO suscripciones_empresa
        (empresa_id, plan, estado, vigente_desde, vigente_hasta)
       VALUES ($1, 'empresa', 'activa', now() - interval '1 day', now() + interval '30 days')`,
      [empresaAId],
    );

    const [empresaB] = (await dataSource.query(
      `
        INSERT INTO empresas (rut, razon_social)
        VALUES ($1, $2)
        RETURNING id
      `,
      [construirRut(cuerpoRutBase + 1), 'Empresa Alertas B SpA'],
    )) as Array<{ id: string }>;

    empresaBId = empresaB.id;

    const [administrador] = (await dataSource.query(
      `
        INSERT INTO usuarios (
          email,
          password_hash,
          nombres,
          apellido_paterno
        )
        VALUES ($1, $2, $3, $4)
        RETURNING id
      `,
      [
        `administrador-alertas-${identificador}@example.com`,
        'hash-e2e-no-utilizado',
        'Administrador',
        'Alertas',
      ],
    )) as Array<{ id: string }>;

    administradorId = administrador.id;

    const [analistaA] = (await dataSource.query(
      `
        INSERT INTO usuarios (
          email,
          password_hash,
          nombres,
          apellido_paterno
        )
        VALUES ($1, $2, $3, $4)
        RETURNING id
      `,
      [
        `analista-a-alertas-${identificador}@example.com`,
        'hash-e2e-no-utilizado',
        'Analista',
        'AlertasA',
      ],
    )) as Array<{ id: string }>;

    analistaAId = analistaA.id;

    const [analistaB] = (await dataSource.query(
      `
        INSERT INTO usuarios (
          email,
          password_hash,
          nombres,
          apellido_paterno
        )
        VALUES ($1, $2, $3, $4)
        RETURNING id
      `,
      [
        `analista-b-alertas-${identificador}@example.com`,
        'hash-e2e-no-utilizado',
        'Analista',
        'AlertasB',
      ],
    )) as Array<{ id: string }>;

    analistaBId = analistaB.id;

    await dataSource.query(
      `
        INSERT INTO membresias_empresa (
          empresa_id,
          usuario_id,
          rol,
          activa
        )
        VALUES ($1, $2, 'administrador', true)
      `,
      [empresaAId, administradorId],
    );

    await dataSource.query(
      `
        INSERT INTO membresias_empresa (
          empresa_id,
          usuario_id,
          rol,
          activa
        )
        VALUES ($1, $2, 'analista_comercial', true)
      `,
      [empresaAId, analistaAId],
    );

    await dataSource.query(
      `
        INSERT INTO membresias_empresa (
          empresa_id,
          usuario_id,
          rol,
          activa
        )
        VALUES ($1, $2, 'analista_comercial', true)
      `,
      [empresaBId, analistaBId],
    );

    await dataSource.query(
      `
        INSERT INTO perfiles_empresa (
          empresa_id,
          palabras_clave,
          codigos_categoria,
          regiones,
          monto_minimo,
          monto_maximo,
          incluir_sin_monto,
          puntaje_minimo_alerta,
          activo
        )
        VALUES (
          $1,
          ARRAY[$2]::text[],
          ARRAY[$3]::text[],
          '{}'::text[],
          NULL,
          NULL,
          true,
          60,
          true
        )
      `,
      [empresaAId, palabraClave, codigoCategoria],
    );

    const insertarLicitacion = async (
      codigoExterno: string,
      nombre: string,
    ): Promise<string> => {
      const [licitacion] = (await dataSource.query(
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
            datos_origen,
            activa_en_listado,
            visto_activo_en,
            detalle_sincronizado_en
          )
          VALUES (
            $1,
            $2,
            $3,
            5,
            'Publicada',
            $4,
            $5,
            $6,
            $7,
            $8::jsonb,
            true,
            now(),
            now()
          )
          RETURNING id
        `,
        [
          codigoExterno,
          nombre,
          'Registro temporal para validar alertas',
          '2026-09-11T12:00:00.000Z',
          '2099-12-31T23:59:59.000Z',
          `ORG-ALERTA-${identificador}`,
          'Organismo de Pruebas de Alertas',
          JSON.stringify({
            campoPrivado: 'este contenido no debe exponerse',
          }),
        ],
      )) as Array<{ id: string }>;

      licitacionIds.push(licitacion.id);

      return licitacion.id;
    };

    const licitacionCoincidenteId = await insertarLicitacion(
      codigoCoincidente,
      `Servicio ${palabraClave}`,
    );

    await insertarLicitacion(
      codigoBajoUmbral,
      `Servicio parcial ${palabraClave}`,
    );

    await dataSource.query(
      `
        INSERT INTO licitacion_items (
          licitacion_id,
          correlativo,
          codigo_categoria,
          nombre_producto
        )
        VALUES ($1, 1, $2, $3)
      `,
      [
        licitacionCoincidenteId,
        codigoCategoria,
        'Producto completamente coincidente',
      ],
    );

    tokenAdministrador = await jwtService.signAsync({
      sub: administradorId,
      email: `administrador-alertas-${identificador}@example.com`,
      esSuperadministrador: false,
    });

    tokenAnalistaA = await jwtService.signAsync({
      sub: analistaAId,
      email: `analista-a-alertas-${identificador}@example.com`,
      esSuperadministrador: false,
    });

    tokenAnalistaB = await jwtService.signAsync({
      sub: analistaBId,
      email: `analista-b-alertas-${identificador}@example.com`,
      esSuperadministrador: false,
    });
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      if (empresaAId && empresaBId) {
        await dataSource.query(
          `
            DELETE FROM empresas
            WHERE id = ANY($1::uuid[])
          `,
          [[empresaAId, empresaBId]],
        );
      }

      if (administradorId && analistaAId && analistaBId) {
        await dataSource.query(
          `
            DELETE FROM usuarios
            WHERE id = ANY($1::uuid[])
          `,
          [[administradorId, analistaAId, analistaBId]],
        );
      }

      if (licitacionIds.length > 0) {
        await dataSource.query(
          `
            DELETE FROM licitaciones
            WHERE id = ANY($1::uuid[])
          `,
          [licitacionIds],
        );
      }
    }

    await app?.close();
  });

  it('/alertas exige autenticacion', async () => {
    await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaAId}/alertas`)
      .expect(401);
  });

  it('/alertas impide acceder desde otra empresa', async () => {
    await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaAId}/alertas`)
      .set('Authorization', `Bearer ${tokenAnalistaB}`)
      .expect(403);
  });

  it('bloquea alertas para empresas sin suscripción Premium', async () => {
    const response = await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaBId}/alertas`)
      .set('Authorization', `Bearer ${tokenAnalistaB}`)
      .expect(403);

    expect(response.body.code).toBe('PLAN_PREMIUM_REQUERIDO');
  });

  it('/alertas/generar exige rol administrador', async () => {
    await request(app.getHttpServer())
      .post(`/api/v1/empresas/${empresaAId}/alertas/generar`)
      .set('Authorization', `Bearer ${tokenAnalistaA}`)
      .expect(403);
  });

  it('genera alertas sobre el umbral sin duplicarlas', async () => {
    const primeraGeneracion = await request(app.getHttpServer())
      .post(`/api/v1/empresas/${empresaAId}/alertas/generar`)
      .set('Authorization', `Bearer ${tokenAdministrador}`)
      .expect(200);

    expect(primeraGeneracion.body).toMatchObject({
      empresaId: empresaAId,
      puntajeMinimoAlerta: 60,
      procesadas: 1,
      creadas: 1,
      actualizadas: 0,
    });

    const segundaGeneracion = await request(app.getHttpServer())
      .post(`/api/v1/empresas/${empresaAId}/alertas/generar`)
      .set('Authorization', `Bearer ${tokenAdministrador}`)
      .expect(200);

    expect(segundaGeneracion.body).toMatchObject({
      empresaId: empresaAId,
      puntajeMinimoAlerta: 60,
      procesadas: 1,
      creadas: 0,
      actualizadas: 1,
    });

    const [conteo] = (await dataSource.query(
      `
        SELECT COUNT(*)::int AS cantidad
        FROM alertas_oportunidades
        WHERE empresa_id = $1
      `,
      [empresaAId],
    )) as Array<{ cantidad: number }>;

    expect(conteo.cantidad).toBe(1);
  });

  it('lista solamente las alertas de la empresa sin exponer datosOrigen', async () => {
    const response = await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaAId}/alertas`)
      .set('Authorization', `Bearer ${tokenAnalistaA}`)
      .query({
        pagina: 1,
        limite: 20,
        leida: false,
      })
      .expect(200);

    expect(response.body.paginacion).toMatchObject({
      pagina: 1,
      limite: 20,
      total: 1,
      totalPaginas: 1,
    });

    expect(response.body.datos).toHaveLength(1);
    expect(response.body.datos[0]).toMatchObject({
      empresaId: empresaAId,
      porcentajeCompatibilidad: 100,
      leida: false,
      leidaEn: null,
      licitacion: {
        codigoExterno: codigoCoincidente,
      },
    });

    expect(response.body.datos[0].licitacion).not.toHaveProperty('datosOrigen');

    alertaId = response.body.datos[0].id as string;
  });

  it('/alertas valida el identificador de la alerta', async () => {
    await request(app.getHttpServer())
      .patch(
        `/api/v1/empresas/${empresaAId}/alertas/identificador-invalido/leida`,
      )
      .set('Authorization', `Bearer ${tokenAnalistaA}`)
      .expect(400);
  });

  it('marca la alerta como leída y permite filtrarla', async () => {
    const marcarResponse = await request(app.getHttpServer())
      .patch(`/api/v1/empresas/${empresaAId}/alertas/${alertaId}/leida`)
      .set('Authorization', `Bearer ${tokenAnalistaA}`)
      .expect(200);

    expect(marcarResponse.body).toMatchObject({
      id: alertaId,
      empresaId: empresaAId,
      leida: true,
    });

    expect(marcarResponse.body.leidaEn).toEqual(expect.any(String));

    const noLeidasResponse = await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaAId}/alertas`)
      .set('Authorization', `Bearer ${tokenAnalistaA}`)
      .query({
        leida: false,
      })
      .expect(200);

    expect(noLeidasResponse.body.paginacion.total).toBe(0);
    expect(noLeidasResponse.body.datos).toEqual([]);

    const leidasResponse = await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaAId}/alertas`)
      .set('Authorization', `Bearer ${tokenAnalistaA}`)
      .query({
        leida: true,
      })
      .expect(200);

    expect(leidasResponse.body.paginacion.total).toBe(1);
    expect(leidasResponse.body.datos[0].id).toBe(alertaId);
    expect(leidasResponse.body.datos[0].leida).toBe(true);
  });
});
