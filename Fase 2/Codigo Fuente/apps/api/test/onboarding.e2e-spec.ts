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

describe('Onboarding gratuito de cuatro pasos (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let jwtService: JwtService;
  let numeroUsuario = 0;

  const identificador = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const prefijoCorreo = `onboarding-${identificador}`;
  const prefijoEmpresa = `Empresa Onboarding ${identificador}`;
  const cuerpoRutBase = 60_000_000 + Math.floor(Math.random() * 9_000_000);

  async function crearUsuario() {
    numeroUsuario += 1;
    const email = `${prefijoCorreo}-${numeroUsuario}@example.com`;
    const [usuario] = (await dataSource.query(
      `
        INSERT INTO usuarios (
          email,
          password_hash,
          nombres,
          apellido_paterno,
          correo_verificado
        )
        VALUES ($1, $2, $3, $4, true)
        RETURNING id
      `,
      [email, 'hash-e2e-no-utilizado', 'Usuario', 'Onboarding'],
    )) as Array<{ id: string }>;

    return {
      id: usuario.id,
      email,
      token: await jwtService.signAsync({
        sub: usuario.id,
        email,
        esSuperadministrador: false,
      }),
    };
  }

  function construirEmpresa(
    rut: string,
    sufijo: string,
    correoContacto: string,
  ) {
    return {
      rut,
      razonSocial: `${prefijoEmpresa} ${sufijo}`,
      nombreFantasia: `GovMarket ${sufijo}`,
      descripcion:
        'Empresa especializada en servicios tecnológicos y soluciones digitales para organizaciones públicas y privadas.',
      sitioWeb: 'govmarket.example.com',
      regionPrincipal: 'Región Metropolitana de Santiago',
      comuna: 'Santiago',
      tamanioEmpresa: 'pequena',
      anioFundacion: 2020,
      correoContacto,
      telefonoContacto: '+56 9 1234 5678',
    };
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();

    dataSource = app.get(DataSource);
    jwtService = app.get(JwtService);
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      await dataSource.query(
        'DELETE FROM empresas WHERE razon_social LIKE $1',
        [`${prefijoEmpresa}%`],
      );
      await dataSource.query('DELETE FROM usuarios WHERE email LIKE $1', [
        `${prefijoCorreo}%`,
      ]);
    }

    await app?.close();
  });

  it('exige autenticación en todo el flujo', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/onboarding/estado')
      .expect(401);
    await request(app.getHttpServer())
      .post('/api/v1/onboarding/empresa')
      .send({})
      .expect(401);
    await request(app.getHttpServer())
      .put('/api/v1/onboarding/etiquetas')
      .send({})
      .expect(401);
    await request(app.getHttpServer())
      .put('/api/v1/onboarding/preferencias')
      .send({})
      .expect(401);
    await request(app.getHttpServer())
      .post('/api/v1/onboarding/confirmar')
      .expect(401);
  });

  it('inicia al usuario nuevo en la información empresarial', async () => {
    const usuario = await crearUsuario();

    const response = await request(app.getHttpServer())
      .get('/api/v1/onboarding/estado')
      .set('Authorization', `Bearer ${usuario.token}`)
      .expect(200);

    expect(response.body).toEqual({
      completado: false,
      pasoActual: 1,
      progreso: 25,
      pasoSiguiente: 'empresa',
      empresa: null,
      membresia: null,
      perfilConfigurado: false,
      perfil: null,
      plan: null,
    });
  });

  it('entrega el catálogo multisectorial de rubros y capacidades', async () => {
    const usuario = await crearUsuario();

    const response = await request(app.getHttpServer())
      .get('/api/v1/licitaciones/catalogo-etiquetas')
      .set('Authorization', `Bearer ${usuario.token}`)
      .expect(200);

    expect(response.body.rubros.length).toBeGreaterThanOrEqual(15);
    expect(response.body.rubros).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ nombre: 'Construcción e infraestructura' }),
        expect.objectContaining({ nombre: 'Tecnología de la información' }),
        expect.objectContaining({ nombre: 'Salud y servicios sanitarios' }),
      ]),
    );
  });

  it('valida toda la información obligatoria de la empresa', async () => {
    const usuario = await crearUsuario();

    const response = await request(app.getHttpServer())
      .post('/api/v1/onboarding/empresa')
      .set('Authorization', `Bearer ${usuario.token}`)
      .send({
        rut: '12.345.678-9',
        razonSocial: 'X',
      })
      .expect(400);

    expect(response.body).toMatchObject({
      statusCode: 400,
      error: 'Bad Request',
    });
  });

  it('impide saltarse pasos del onboarding', async () => {
    const usuario = await crearUsuario();
    const datosEmpresa = construirEmpresa(
      construirRut(cuerpoRutBase + numeroUsuario),
      'sin saltos',
      usuario.email,
    );

    await request(app.getHttpServer())
      .post('/api/v1/onboarding/empresa')
      .set('Authorization', `Bearer ${usuario.token}`)
      .send(datosEmpresa)
      .expect(201);

    await request(app.getHttpServer())
      .put('/api/v1/onboarding/preferencias')
      .set('Authorization', `Bearer ${usuario.token}`)
      .send({
        regiones: ['Región Metropolitana de Santiago'],
        montoMinimo: null,
        montoMaximo: null,
        incluirSinMonto: true,
        tiposOportunidad: ['licitacion_publica'],
        frecuenciaAlertas: 'diaria',
        palabrasClave: [],
      })
      .expect(400);

    await request(app.getHttpServer())
      .post('/api/v1/onboarding/confirmar')
      .set('Authorization', `Bearer ${usuario.token}`)
      .expect(400);
  });

  it('guarda cada paso, permite reanudar y activa el perfil al confirmar', async () => {
    const usuario = await crearUsuario();
    const rut = construirRut(cuerpoRutBase + numeroUsuario);
    const datosEmpresa = construirEmpresa(rut, 'principal', usuario.email);

    const informacion = await request(app.getHttpServer())
      .post('/api/v1/onboarding/empresa')
      .set('Authorization', `Bearer ${usuario.token}`)
      .send(datosEmpresa)
      .expect(201);

    expect(informacion.body).toMatchObject({
      completado: false,
      pasoActual: 2,
      progreso: 50,
      pasoSiguiente: 'etiquetas',
      empresa: {
        rut,
        razonSocial: datosEmpresa.razonSocial,
        nombreFantasia: datosEmpresa.nombreFantasia,
        sitioWeb: 'https://govmarket.example.com',
        onboardingPaso: 2,
        onboardingCompletado: false,
      },
      membresia: {
        rol: 'administrador',
        activa: true,
      },
      perfilConfigurado: false,
      perfil: null,
      plan: {
        plan: 'gratuito',
        estado: 'sin_suscripcion',
        premiumVigente: false,
      },
    });

    const empresaId = informacion.body.empresa.id as string;

    const etiquetas = await request(app.getHttpServer())
      .put('/api/v1/onboarding/etiquetas')
      .set('Authorization', `Bearer ${usuario.token}`)
      .send({
        etiquetasCapacidades: [
          'Desarrollo de software',
          'Cloud',
          'cloud',
          'Ciberseguridad',
        ],
      })
      .expect(200);

    expect(etiquetas.body).toMatchObject({
      completado: false,
      pasoActual: 3,
      progreso: 75,
      pasoSiguiente: 'preferencias',
      perfil: {
        etiquetasCapacidades: [
          'Desarrollo de software',
          'Cloud',
          'Ciberseguridad',
        ],
        activo: false,
      },
    });

    const preferencias = await request(app.getHttpServer())
      .put('/api/v1/onboarding/preferencias')
      .set('Authorization', `Bearer ${usuario.token}`)
      .send({
        regiones: ['Región Metropolitana de Santiago', 'Región de Valparaíso'],
        montoMinimo: 1_000_000,
        montoMaximo: 100_000_000,
        incluirSinMonto: true,
        tiposOportunidad: [
          'licitacion_publica',
          'compra_agil',
          'convenio_marco',
        ],
        frecuenciaAlertas: 'diaria',
        palabrasClave: ['transformación digital', 'servicios TI'],
      })
      .expect(200);

    expect(preferencias.body).toMatchObject({
      completado: false,
      pasoActual: 4,
      progreso: 100,
      pasoSiguiente: 'resumen',
      perfil: {
        regiones: ['Región Metropolitana de Santiago', 'Región de Valparaíso'],
        montoMinimo: 1_000_000,
        montoMaximo: 100_000_000,
        incluirSinMonto: true,
        tiposOportunidad: [
          'licitacion_publica',
          'compra_agil',
          'convenio_marco',
        ],
        frecuenciaAlertas: 'diaria',
        palabrasClave: ['transformación digital', 'servicios ti'],
        activo: false,
      },
    });

    const estadoReanudado = await request(app.getHttpServer())
      .get('/api/v1/onboarding/estado')
      .set('Authorization', `Bearer ${usuario.token}`)
      .expect(200);

    expect(estadoReanudado.body).toMatchObject({
      pasoSiguiente: 'resumen',
      empresa: { id: empresaId },
      perfil: { activo: false },
    });

    const confirmacion = await request(app.getHttpServer())
      .post('/api/v1/onboarding/confirmar')
      .set('Authorization', `Bearer ${usuario.token}`)
      .expect(200);

    expect(confirmacion.body).toMatchObject({
      completado: true,
      pasoActual: 4,
      progreso: 100,
      pasoSiguiente: 'dashboard',
      empresa: {
        id: empresaId,
        onboardingCompletado: true,
      },
      perfilConfigurado: true,
      perfil: {
        activo: true,
      },
      plan: {
        plan: 'gratuito',
        premiumVigente: false,
      },
    });

    const [registro] = (await dataSource.query(
      `
        SELECT
          e.onboarding_paso AS "paso",
          e.onboarding_completado AS "completado",
          p.activo AS "perfilActivo"
        FROM empresas e
        INNER JOIN perfiles_empresa p ON p.empresa_id = e.id
        WHERE e.id = $1
      `,
      [empresaId],
    )) as Array<{
      paso: number;
      completado: boolean;
      perfilActivo: boolean;
    }>;

    expect(registro).toEqual({
      paso: 4,
      completado: true,
      perfilActivo: true,
    });
  });

  it('impide registrar nuevamente un RUT desde otra cuenta', async () => {
    const propietario = await crearUsuario();
    const segundoUsuario = await crearUsuario();
    const rut = construirRut(cuerpoRutBase + numeroUsuario + 200);

    await request(app.getHttpServer())
      .post('/api/v1/onboarding/empresa')
      .set('Authorization', `Bearer ${propietario.token}`)
      .send(construirEmpresa(rut, 'RUT único', propietario.email))
      .expect(201);

    const duplicada = await request(app.getHttpServer())
      .post('/api/v1/onboarding/empresa')
      .set('Authorization', `Bearer ${segundoUsuario.token}`)
      .send(construirEmpresa(rut, 'duplicada', segundoUsuario.email))
      .expect(409);

    expect(duplicada.body.message).toBe(
      'Ya existe una empresa registrada con ese RUT',
    );

    const estadoSegundoUsuario = await request(app.getHttpServer())
      .get('/api/v1/onboarding/estado')
      .set('Authorization', `Bearer ${segundoUsuario.token}`)
      .expect(200);

    expect(estadoSegundoUsuario.body.pasoSiguiente).toBe('empresa');
  });
});
