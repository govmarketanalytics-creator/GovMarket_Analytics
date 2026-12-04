import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';

interface DatosLicitacionPrueba {
  codigoExterno: string;
  nombre: string;
  montoEstimado: number;
  fechaCierre: string;
  region: string;
}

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

describe('Motor de compatibilidad de oportunidades (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let empresaAId: string;
  let empresaBId: string;
  let usuarioAId: string;
  let usuarioBId: string;
  let tokenUsuarioA: string;
  let tokenUsuarioB: string;
  let tokenSuperadministrador: string;

  const licitacionIds: string[] = [];
  const identificador = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const cuerpoRutBase = 60000000 + Math.floor(Math.random() * 8_000_000);

  const palabraClaveA = `nube-e2e-${identificador}`;
  const palabraClaveB = `observabilidad-e2e-${identificador}`;
  const codigoCategoria = `CAT-E2E-${identificador}`;
  const regionPerfil = `Region E2E ${identificador}`;
  const montoCoincidente = 12_345_678.91;

  const codigoTotal = `9800-${identificador}-L126`;
  const codigoParcial = `9801-${identificador}-L126`;
  const codigoSinCoincidencia = `9802-${identificador}-L126`;
  const codigoVencido = `9803-${identificador}-L126`;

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
      [construirRut(cuerpoRutBase), 'Empresa Motor de Oportunidades A SpA'],
    )) as Array<{ id: string }>;

    empresaAId = empresaA.id;

    const [empresaB] = (await dataSource.query(
      `
        INSERT INTO empresas (rut, razon_social)
        VALUES ($1, $2)
        RETURNING id
      `,
      [construirRut(cuerpoRutBase + 1), 'Empresa Motor de Oportunidades B SpA'],
    )) as Array<{ id: string }>;

    empresaBId = empresaB.id;

    const [usuarioA] = (await dataSource.query(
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
        `oportunidades-a-${identificador}@example.com`,
        'hash-e2e-no-utilizado',
        'Analista',
        'OportunidadesA',
      ],
    )) as Array<{ id: string }>;

    usuarioAId = usuarioA.id;

    const [usuarioB] = (await dataSource.query(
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
        `oportunidades-b-${identificador}@example.com`,
        'hash-e2e-no-utilizado',
        'Analista',
        'OportunidadesB',
      ],
    )) as Array<{ id: string }>;

    usuarioBId = usuarioB.id;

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
      [empresaAId, usuarioAId],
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
      [empresaBId, usuarioBId],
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
          activo
        )
        VALUES (
          $1,
          ARRAY[$2, $3]::text[],
          ARRAY[$4]::text[],
          ARRAY[$5]::text[],
          $6,
          $7,
          false,
          true
        )
      `,
      [
        empresaAId,
        palabraClaveA,
        palabraClaveB,
        codigoCategoria,
        regionPerfil,
        montoCoincidente,
        montoCoincidente,
      ],
    );

    const insertarLicitacion = async (
      datos: DatosLicitacionPrueba,
    ): Promise<string> => {
      const [licitacion] = (await dataSource.query(
        `
          INSERT INTO licitaciones (
            codigo_externo,
            nombre,
            descripcion,
            codigo_estado,
            estado,
            moneda,
            monto_estimado,
            fecha_publicacion,
            fecha_cierre,
            codigo_organismo,
            nombre_organismo,
            region_unidad,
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
            'CLP',
            $4,
            $5,
            $6,
            $7,
            $8,
            $9,
            $10::jsonb,
            true,
            now(),
            now()
          )
          RETURNING id
        `,
        [
          datos.codigoExterno,
          datos.nombre,
          'Registro temporal para validar el motor de oportunidades',
          datos.montoEstimado,
          '2026-09-11T12:00:00.000Z',
          datos.fechaCierre,
          `ORG-MOTOR-${identificador}`,
          'Organismo de Pruebas del Motor',
          datos.region,
          JSON.stringify({
            campoPrivado: 'este contenido no debe exponerse',
          }),
        ],
      )) as Array<{ id: string }>;

      licitacionIds.push(licitacion.id);

      return licitacion.id;
    };

    const licitacionTotalId = await insertarLicitacion({
      codigoExterno: codigoTotal,
      nombre: `${palabraClaveA} ${palabraClaveB}`,
      montoEstimado: montoCoincidente,
      fechaCierre: '2099-12-31T23:59:59.000Z',
      region: regionPerfil,
    });

    await insertarLicitacion({
      codigoExterno: codigoParcial,
      nombre: `Servicio ${palabraClaveA}`,
      montoEstimado: montoCoincidente,
      fechaCierre: '2099-11-30T23:59:59.000Z',
      region: 'Region sin coincidencia',
    });

    const licitacionSinCoincidenciaId = await insertarLicitacion({
      codigoExterno: codigoSinCoincidencia,
      nombre: 'Adquisicion completamente diferente',
      montoEstimado: 999,
      fechaCierre: '2099-10-31T23:59:59.000Z',
      region: 'Otra region',
    });

    await dataSource.query(
      `
        UPDATE licitaciones
        SET codigo_estado = 8, estado = 'Adjudicada'
        WHERE id = $1
      `,
      [licitacionSinCoincidenciaId],
    );

    const licitacionVencidaId = await insertarLicitacion({
      codigoExterno: codigoVencido,
      nombre: `${palabraClaveA} ${palabraClaveB}`,
      montoEstimado: montoCoincidente,
      fechaCierre: '2020-01-01T00:00:00.000Z',
      region: regionPerfil,
    });

    await dataSource.query(
      `
        INSERT INTO licitacion_items (
          licitacion_id,
          correlativo,
          codigo_categoria,
          nombre_producto,
          descripcion
        )
        VALUES ($1, 1, $2, $3, $4)
      `,
      [
        licitacionTotalId,
        codigoCategoria,
        'Producto con categoria coincidente',
        palabraClaveB,
      ],
    );

    await dataSource.query(
      `
        INSERT INTO licitacion_items (
          licitacion_id,
          correlativo,
          codigo_categoria,
          nombre_producto,
          descripcion
        )
        VALUES ($1, 1, $2, $3, $4)
      `,
      [
        licitacionVencidaId,
        codigoCategoria,
        'Producto vencido con categoria coincidente',
        palabraClaveB,
      ],
    );

    tokenUsuarioA = await jwtService.signAsync({
      sub: usuarioAId,
      email: `oportunidades-a-${identificador}@example.com`,
      esSuperadministrador: false,
    });

    tokenUsuarioB = await jwtService.signAsync({
      sub: usuarioBId,
      email: `oportunidades-b-${identificador}@example.com`,
      esSuperadministrador: false,
    });

    tokenSuperadministrador = await jwtService.signAsync({
      sub: usuarioAId,
      email: `oportunidades-a-${identificador}@example.com`,
      esSuperadministrador: true,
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

      if (usuarioAId && usuarioBId) {
        await dataSource.query(
          `
            DELETE FROM usuarios
            WHERE id = ANY($1::uuid[])
          `,
          [[usuarioAId, usuarioBId]],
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

  it('/oportunidades exige autenticacion', async () => {
    await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaAId}/oportunidades`)
      .expect(401);
  });

  it('/oportunidades impide acceder desde otra empresa', async () => {
    await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaAId}/oportunidades`)
      .set('Authorization', `Bearer ${tokenUsuarioB}`)
      .expect(403);
  });

  it('/oportunidades exige que la empresa tenga un perfil', async () => {
    await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaBId}/oportunidades`)
      .set('Authorization', `Bearer ${tokenUsuarioB}`)
      .expect(404);
  });

  it('el buscador general lista todas las licitaciones sin depender del perfil', async () => {
    const response = await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaBId}/oportunidades`)
      .set('Authorization', `Bearer ${tokenUsuarioB}`)
      .query({
        alcance: 'todas',
        texto: identificador,
        soloVigentes: false,
        orden: 'fecha_desc',
        pagina: 1,
        limite: 10,
      })
      .expect(200);

    expect(response.body.alcance).toBe('todas');
    expect(response.body.perfil).toBeNull();
    expect(response.body.paginacion.total).toBe(4);
    expect(
      response.body.datos.map(
        (oportunidad: { codigoExterno: string }) => oportunidad.codigoExterno,
      ),
    ).toEqual(
      expect.arrayContaining([
        codigoTotal,
        codigoParcial,
        codigoSinCoincidencia,
        codigoVencido,
      ]),
    );
  });

  it('pagina el buscador general sin repetir ni omitir resultados', async () => {
    const consultarPagina = (pagina: number) =>
      request(app.getHttpServer())
        .get(`/api/v1/empresas/${empresaBId}/oportunidades`)
        .set('Authorization', `Bearer ${tokenUsuarioB}`)
        .query({
          alcance: 'todas',
          texto: identificador,
          soloVigentes: false,
          orden: 'fecha_desc',
          pagina,
          limite: 2,
        })
        .expect(200);

    const [primera, segunda] = await Promise.all([
      consultarPagina(1),
      consultarPagina(2),
    ]);
    const codigos = [...primera.body.datos, ...segunda.body.datos].map(
      (oportunidad: { codigoExterno: string }) => oportunidad.codigoExterno,
    );

    expect(primera.body.paginacion).toMatchObject({
      pagina: 1,
      limite: 2,
      total: 4,
      totalPaginas: 2,
    });
    expect(segunda.body.paginacion.pagina).toBe(2);
    expect(new Set(codigos).size).toBe(4);
    expect(codigos).toEqual(
      expect.arrayContaining([
        codigoTotal,
        codigoParcial,
        codigoSinCoincidencia,
        codigoVencido,
      ]),
    );
  });

  it('/oportunidades valida el puntaje mínimo', async () => {
    await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaAId}/oportunidades`)
      .set('Authorization', `Bearer ${tokenUsuarioA}`)
      .query({
        puntajeMinimo: 101,
      })
      .expect(400);
  });

  it('calcula y ordena las oportunidades vigentes', async () => {
    const response = await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaAId}/oportunidades`)
      .set('Authorization', `Bearer ${tokenUsuarioA}`)
      .query({
        pagina: 1,
        limite: 10,
        puntajeMinimo: 20,
      })
      .expect(200);

    expect(response.body.paginacion).toMatchObject({
      pagina: 1,
      limite: 10,
      total: 2,
      totalPaginas: 1,
    });

    expect(response.body.datos).toHaveLength(2);
    expect(response.body.datos[0].codigoExterno).toBe(codigoTotal);
    expect(response.body.datos[0].porcentajeCompatibilidad).toBe(100);

    const oportunidadTotal = response.body.datos.find(
      (oportunidad: { codigoExterno: string }) =>
        oportunidad.codigoExterno === codigoTotal,
    );

    expect(oportunidadTotal).toMatchObject({
      porcentajeCompatibilidad: 100,
      coincidencias: {
        palabrasClave: [palabraClaveA, palabraClaveB],
        codigosCategoria: [codigoCategoria],
        region: true,
        monto: true,
      },
    });

    expect(oportunidadTotal).not.toHaveProperty('datosOrigen');

    const oportunidadParcial = response.body.datos.find(
      (oportunidad: { codigoExterno: string }) =>
        oportunidad.codigoExterno === codigoParcial,
    );

    expect(oportunidadParcial).toMatchObject({
      porcentajeCompatibilidad: 35,
      coincidencias: {
        palabrasClave: [palabraClaveA],
        codigosCategoria: [],
        region: false,
        monto: true,
      },
    });

    expect(
      response.body.datos.some(
        (oportunidad: { codigoExterno: string }) =>
          oportunidad.codigoExterno === codigoSinCoincidencia,
      ),
    ).toBe(false);

    expect(
      response.body.datos.some(
        (oportunidad: { codigoExterno: string }) =>
          oportunidad.codigoExterno === codigoVencido,
      ),
    ).toBe(false);
  });

  it('permite incluir licitaciones vencidas explícitamente', async () => {
    const response = await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaAId}/oportunidades`)
      .set('Authorization', `Bearer ${tokenUsuarioA}`)
      .query({
        pagina: 1,
        limite: 10,
        puntajeMinimo: 20,
        soloVigentes: false,
      })
      .expect(200);

    expect(response.body.paginacion.total).toBe(3);

    const oportunidadVencida = response.body.datos.find(
      (oportunidad: { codigoExterno: string }) =>
        oportunidad.codigoExterno === codigoVencido,
    );

    expect(oportunidadVencida).toBeDefined();
    expect(oportunidadVencida.porcentajeCompatibilidad).toBe(100);
  });

  it('permite buscar y entrega datos para los filtros del buscador', async () => {
    const response = await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaAId}/oportunidades`)
      .set('Authorization', `Bearer ${tokenUsuarioA}`)
      .query({
        texto: palabraClaveA,
        orden: 'fecha_desc',
        pagina: 1,
        limite: 10,
      })
      .expect(200);

    expect(response.body.datos).toHaveLength(2);
    expect(response.body.resumen).toMatchObject({
      oportunidadesActivas: 2,
    });
    expect(response.body.filtrosDisponibles.regiones).toContain(regionPerfil);
    expect(response.body.filtrosDisponibles.organismos).toEqual(
      expect.any(Array),
    );
  });

  it('entrega el resumen ejecutivo del dashboard con datos reales', async () => {
    const response = await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaAId}/oportunidades/dashboard/resumen`)
      .set('Authorization', `Bearer ${tokenUsuarioA}`)
      .expect(200);

    expect(response.body.metricas).toMatchObject({
      oportunidadesActivas: expect.any(Number),
      montoTotalDisponible: null,
      montosPorMoneda: [],
      oportunidadesSinMonto: null,
      nuevasSemana: null,
      cierran48Horas: expect.any(Number),
      cierranSemana: expect.any(Number),
      organismosCompradores: null,
    });
    expect(response.body.metricas.oportunidadesActivas).toBeGreaterThanOrEqual(
      3,
    );
    expect(response.body.versionContrato).toBe(3);
    expect(response.body.acceso.premium).toBe(false);
    expect(response.body.tratamientoMonetario.conversionAPesos).toBe(false);
    for (const grupo of response.body.metricas.montosPorMoneda) {
      expect(grupo.cantidad).toBe(grupo.conMonto + grupo.sinMonto);
      if (!grupo.monedaReconocida || grupo.conMonto === 0) expect(grupo.montoTotal).toBeNull();
      else expect(grupo.montoTotal).toMatch(/^-?\d+(?:\.\d+)?$/);
    }
    expect(response.body).not.toHaveProperty('oportunidadesDestacadas');
    expect(response.body.metricas).not.toHaveProperty('altaCompatibilidad');
    expect(response.body.agendaCierres).toEqual([]);
    expect(response.body.distribucionCategorias).toEqual([]);
    expect(response.body.calidad.baseCompradores).toBeNull();
    expect(response.body.evolucionMontos).toEqual(expect.any(Array));
    expect(response.body.organismos).toEqual(expect.any(Array));
    expect(response.body.regiones).toEqual(expect.any(Array));
    expect(response.body.actividadReciente).toEqual(expect.any(Array));
    expect(response.body.etiquetasRelevantes).toEqual([]);
  });

  it('el dashboard Premium se habilita por vigencia real y se retira al vencer', async () => {
    const [suscripcion] = await dataSource.query<Array<{ id: string }>>(
      `INSERT INTO suscripciones_empresa (empresa_id, plan, estado, vigente_desde, vigente_hasta)
       VALUES ($1, 'individual', 'activa', now() - INTERVAL '1 minute', now() + INTERVAL '1 day')
       RETURNING id`, [empresaAId],
    );
    try {
      const premium = await request(app.getHttpServer())
        .get(`/api/v1/empresas/${empresaAId}/oportunidades/dashboard/resumen`)
        .set('Authorization', `Bearer ${tokenUsuarioA}`).expect(200);
      expect(premium.body.acceso.premium).toBe(true);
      expect(premium.body.calidad.baseCategorias).toEqual(expect.any(Number));
      expect(premium.body.metricas.montosPorMoneda.length).toBeGreaterThan(0);
      expect(premium.body.agendaCierres.length).toBeGreaterThan(0);
      expect(premium.body.etiquetasRelevantes).toContain(palabraClaveA);
      expect(premium.body.horizonteCierres.reduce((n: number, f: { cantidad: number }) => n + f.cantidad, 0))
        .toBe(premium.body.metricas.oportunidadesActivas);
      await dataSource.query(`UPDATE suscripciones_empresa
        SET vigente_desde = now() - INTERVAL '2 days', vigente_hasta = now() - INTERVAL '1 day'
        WHERE id = $1 AND empresa_id = $2`, [suscripcion.id, empresaAId]);
      const vencido = await request(app.getHttpServer())
        .get(`/api/v1/empresas/${empresaAId}/oportunidades/dashboard/resumen`)
        .set('Authorization', `Bearer ${tokenUsuarioA}`).expect(200);
      expect(vencido.body.acceso.premium).toBe(false);
      expect(vencido.body.metricas.montosPorMoneda).toEqual([]);
      expect(vencido.body.agendaCierres).toEqual([]);
    } finally {
      await dataSource.query('DELETE FROM suscripciones_empresa WHERE id = $1 AND empresa_id = $2', [suscripcion.id, empresaAId]);
    }
  });

  it('limita el detalle para una empresa con plan gratuito', async () => {
    const response = await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaAId}/oportunidades/${codigoTotal}`)
      .set('Authorization', `Bearer ${tokenUsuarioA}`)
      .expect(200);

    expect(response.body.codigoExterno).toBe(codigoTotal);
    expect(response.body.porcentajeCompatibilidad).toBe(100);
    expect(response.body.acceso).toMatchObject({
      completo: false,
      planRequerido: 'premium',
    });
    expect(response.body.items).toEqual([]);
    expect(response.body.documentos).toEqual([]);
    expect(response.body.recomendaciones).toEqual([]);
    expect(response.body.urlMercadoPublico).toBeNull();
    expect(response.body).not.toHaveProperty('datosOrigen');
  });

  it('entrega el detalle completo a un superadministrador', async () => {
    const response = await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaAId}/oportunidades/${codigoTotal}`)
      .set('Authorization', `Bearer ${tokenSuperadministrador}`)
      .expect(200);

    expect(response.body.codigoExterno).toBe(codigoTotal);
    expect(response.body.acceso).toMatchObject({
      completo: true,
      planRequerido: null,
    });
    expect(response.body.items).toHaveLength(1);
    expect(response.body.desgloseCompatibilidad).toEqual(expect.any(Array));
    expect(response.body.recomendaciones).toEqual(expect.any(Array));
    expect(response.body.urlMercadoPublico).toBe(
      `https://www.mercadopublico.cl/Procurement/Modules/RFB/DetailsAcquisition.aspx?idlicitacion=${codigoTotal}`,
    );
    expect(response.body).not.toHaveProperty('datosOrigen');
  });
});
