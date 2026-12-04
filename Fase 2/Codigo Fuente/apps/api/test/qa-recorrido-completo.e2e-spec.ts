/**
 * GovMarket Analytics - QA de recorrido continuo contra PostgreSQL QA local.
 * IMPORTANTE: este archivo CREA registros temporales y los elimina al finalizar.
 * Transbank se sustituye por un doble de prueba: no se llama al servicio externo.
 */
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { TransbankWebpayService } from '../src/pagos/transbank-webpay.service';

type Modo = 'anulada' | 'rechazada' | 'autorizada';
type Orden = { buyOrder: string; sessionId: string; monto: number; modo: Modo };

const base = '/api/v1';
const sello = `${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;
const email = `qa-recorrido-${sello}@example.com`;
const password = 'Prueba de flujo GovMarket 2026!';
const razonSocial = `QA RECORRIDO GMA ${sello}`;
const ordenes = new Map<string, Orden>();
let modo: Modo = 'anulada';
let secuencia = 0;

function rutDePrueba() {
  const cuerpo = String(70_000_000 + (Number.parseInt(randomBytes(3).toString('hex'), 16) % 20_000_000));
  let suma = 0;
  let factor = 2;
  for (let i = cuerpo.length - 1; i >= 0; i--) {
    suma += Number(cuerpo[i]) * factor;
    factor = factor === 7 ? 2 : factor + 1;
  }
  const resto = 11 - (suma % 11);
  const dv = resto === 11 ? '0' : resto === 10 ? 'K' : String(resto);
  return `${cuerpo}-${dv}`;
}

const simularTransbank = {
  crear: vi.fn(async (buyOrder: string, sessionId: string, monto: number) => {
    const token = `qa-simulado-${sello}-${++secuencia}`;
    ordenes.set(token, { buyOrder, sessionId, monto, modo });
    return { token, url: 'https://webpay3gint.transbank.cl/webpayserver/initTransaction' };
  }),
  confirmar: vi.fn(async (token: string) => {
    const orden = ordenes.get(token);
    if (!orden) throw new Error('Token de prueba desconocido');
    const aprobado = orden.modo === 'autorizada';
    return {
      amount: orden.monto,
      status: aprobado ? 'AUTHORIZED' : 'FAILED',
      buy_order: orden.buyOrder,
      session_id: orden.sessionId,
      card_detail: { card_number: '6623' },
      transaction_date: new Date().toISOString(),
      authorization_code: aprobado ? 'QA123' : '',
      payment_type_code: 'VN',
      response_code: aprobado ? 0 : -1,
      installments_number: 0,
    };
  }),
};

describe('GMA QA: cuenta nueva -> onboarding -> oportunidades -> Premium simulado', () => {
  let app: INestApplication | undefined;
  let db: DataSource | undefined;
  let token = '';
  let empresaId = '';

  function auth() {
    if (!token) throw new Error('No se obtuvo el token del registro');
    return `Bearer ${token}`;
  }

  function urlEmpresa(sufijo: string) {
    if (!empresaId) throw new Error('No se creó la empresa de QA');
    return `${base}/empresas/${empresaId}/${sufijo}`;
  }

  async function iniciar(modoPago: Modo) {
    modo = modoPago;
    const respuesta = await request(app!.getHttpServer())
      .post(urlEmpresa('pagos/webpay-plus/iniciar'))
      .set('Authorization', auth())
      .send({ plan: 'individual' })
      .expect(200);
    expect(respuesta.body).toMatchObject({
      ambiente: 'integracion', pagoReal: false,
      formulario: { metodo: 'POST' },
    });
    const tokenWs = respuesta.body.formulario?.tokenWs as string;
    expect(typeof tokenWs).toBe('string');
    expect(ordenes.has(tokenWs)).toBe(true);
    return { pagoId: respuesta.body.pagoId as string, tokenWs, orden: ordenes.get(tokenWs)! };
  }

  beforeAll(async () => {
    // Falla ANTES de iniciar Nest o abrir una conexión si se cambió el destino.
    const env = process.env;
    const seguro = env.GMA_QA_MODO === 'flujo-v1' &&
      env.DB_HOST === '127.0.0.1' &&
      env.DB_PORT === '5432' &&
      env.DB_USERNAME === 'gma_qa' &&
      env.DB_NAME === 'govmarket_analytics_qa' &&
      env.DB_SSL === 'false' &&
      env.NODE_ENV === 'test' &&
      env.TRANSBANK_ENVIRONMENT === 'integration' &&
      env.MERCADO_PUBLICO_CONSULTAS_HABILITADAS === 'false' &&
      env.AUTOMATIZACION_HABILITADA === 'false' &&
      env.NOTICIAS_HABILITADAS === 'false';
    if (!seguro) {
      throw new Error('QA BLOQUEADO: solo se permite localhost/govmarket_analytics_qa/gma_qa, sin proveedores externos');
    }

    const modulo = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(TransbankWebpayService)
      .useValue(simularTransbank)
      .compile();
    app = modulo.createNestApplication();
    configureApp(app);
    await app.init();
    db = app.get(DataSource);
    const [contexto] = await db.query(
      `SELECT current_database() AS db, current_user AS usuario,
              host(inet_server_addr()) AS host, inet_server_port() AS puerto`,
    ) as Array<{ db: string; usuario: string; host: string; puerto: number }>;
    if (contexto.db !== 'govmarket_analytics_qa' || contexto.usuario !== 'gma_qa' ||
        contexto.host !== '127.0.0.1' || Number(contexto.puerto) !== 5432) {
      throw new Error('QA BLOQUEADO: destino real diferente. DATOS DE DIAGNOSTICO SIN CLAVE: ' + JSON.stringify({
        esperado: { db: 'govmarket_analytics_qa', usuario: 'gma_qa', host: '127.0.0.1', puerto: 5432 },
        real: { db: contexto.db, usuario: contexto.usuario, host: contexto.host, puerto: Number(contexto.puerto) },
        typeorm: {
          host: (db.options as {host?: string}).host,
          puerto: (db.options as {port?: number}).port,
          base: (db.options as {database?: string}).database,
          usuario: (db.options as {username?: string}).username,
        },
      }));
    }
  }, 30000);

  afterAll(async () => {
    // Eliminar exclusivamente la empresa y cuenta creadas con este identificador.
    // Los FK de las tablas dependientes usan ON DELETE CASCADE.
    try {
      if (db?.isInitialized) {
        if (empresaId) {
          await db.query('DELETE FROM empresas WHERE id = $1 AND razon_social = $2', [empresaId, razonSocial]);
        }
        await db.query('DELETE FROM usuarios WHERE email = $1', [email]);
        const [residuos] = await db.query(
          `SELECT (SELECT COUNT(*)::int FROM usuarios WHERE email=$1) AS usuarios,
                  (SELECT COUNT(*)::int FROM empresas WHERE razon_social=$2) AS empresas`,
          [email, razonSocial],
        ) as Array<{ usuarios: number; empresas: number }>;
        if (residuos.usuarios !== 0 || residuos.empresas !== 0) {
          throw new Error('LIMPIEZA QA INCOMPLETA: revisar registros de la ejecución');
        }
      }
    } finally {
      await app?.close();
    }
  }, 30000);

  it('01 | rechaza registro inválido y acceso sin token', async () => {
    await request(app!.getHttpServer()).get(`${base}/onboarding/estado`).expect(401);
    await request(app!.getHttpServer()).post(`${base}/auth/registro`).send({
      nombres: 'QA', apellidoPaterno: 'Recorrido', email, password,
      confirmarPassword: password, esSuperadministrador: true,
    }).expect(400);
  });

  it('02 | crea usuario nuevo, verifica sesión, duplicados y acceso', async () => {
    const registro = await request(app!.getHttpServer()).post(`${base}/auth/registro`).send({
      nombres: 'Prueba', apellidoPaterno: 'Recorrido', apellidoMaterno: 'Integral',
      email: email.toUpperCase(), password, confirmarPassword: password,
    }).expect(201);
    token = registro.body.accessToken as string;
    expect(token.length).toBeGreaterThan(20);
    const yo = await request(app!.getHttpServer()).get(`${base}/auth/me`)
      .set('Authorization', auth()).expect(200);
    expect(yo.body).toMatchObject({ email, esSuperadministrador: false });
    expect(yo.body).not.toHaveProperty('passwordHash');
    await request(app!.getHttpServer()).post(`${base}/auth/login`)
      .send({ email, password: 'clave incorrecta de QA' }).expect(401);
    await request(app!.getHttpServer()).post(`${base}/auth/login`)
      .send({ email, password }).expect(200);
    await request(app!.getHttpServer()).post(`${base}/auth/registro`).send({
      nombres: 'Prueba', apellidoPaterno: 'Recorrido', email, password,
      confirmarPassword: password,
    }).expect(409);
  });

  it('03 | completa onboarding, empresa, capacidades y preferencias', async () => {
    const estado = await request(app!.getHttpServer()).get(`${base}/onboarding/estado`)
      .set('Authorization', auth()).expect(200);
    expect(estado.body).toMatchObject({ pasoSiguiente: 'empresa', empresa: null });

    const empresa = await request(app!.getHttpServer()).post(`${base}/onboarding/empresa`)
      .set('Authorization', auth()).send({
        rut: rutDePrueba(), razonSocial, nombreFantasia: 'GovMarket QA',
        descripcion: 'Empresa de QA para validar el recorrido de cliente y oportunidades de software.',
        sitioWeb: 'qa.govmarket.example.com',
        regionPrincipal: 'Región Metropolitana de Santiago', comuna: 'Santiago',
        tamanioEmpresa: 'pequena', anioFundacion: 2020,
        correoContacto: email, telefonoContacto: '+56 9 1234 5678',
      }).expect(201);
    empresaId = empresa.body.empresa?.id as string;
    expect(empresaId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(empresa.body.pasoSiguiente).toBe('etiquetas');

    const etiquetas = await request(app!.getHttpServer()).put(`${base}/onboarding/etiquetas`)
      .set('Authorization', auth())
      .send({ etiquetasCapacidades: ['Desarrollo de software', 'Cloud', 'Ciberseguridad'] })
      .expect(200);
    expect(etiquetas.body.pasoSiguiente).toBe('preferencias');

    const preferencias = await request(app!.getHttpServer()).put(`${base}/onboarding/preferencias`)
      .set('Authorization', auth()).send({
        regiones: ['Región Metropolitana de Santiago'],
        montoMinimo: null, montoMaximo: null, incluirSinMonto: true,
        tiposOportunidad: ['licitacion_publica'], frecuenciaAlertas: 'diaria',
        palabrasClave: ['mantenimiento', 'software'],
      }).expect(200);
    expect(preferencias.body.pasoSiguiente).toBe('resumen');

    const confirmacion = await request(app!.getHttpServer()).post(`${base}/onboarding/confirmar`)
      .set('Authorization', auth()).expect(200);
    expect(confirmacion.body).toMatchObject({ completado: true, pasoSiguiente: 'dashboard' });
    const plan = await request(app!.getHttpServer()).get(`${base}/empresas/${empresaId}/plan`)
      .set('Authorization', auth()).expect(200);
    expect(plan.body).toMatchObject({ plan: 'gratuito', premiumVigente: false });
  });

  it('04 | consulta oportunidades, dashboard y restricción Premium', async () => {
    const todas = await request(app!.getHttpServer()).get(urlEmpresa('oportunidades'))
      .query({ alcance: 'todas', soloVigentes: 'true', pagina: 1, limite: 5 })
      .set('Authorization', auth()).expect(200);
    expect(Array.isArray(todas.body.datos)).toBe(true);
    expect(typeof todas.body.paginacion?.total).toBe('number');

    const recomendadas = await request(app!.getHttpServer()).get(urlEmpresa('oportunidades'))
      .query({ alcance: 'recomendadas', pagina: 1, limite: 5 })
      .set('Authorization', auth()).expect(200);
    expect(Array.isArray(recomendadas.body.datos)).toBe(true);

    const dashboard = await request(app!.getHttpServer())
      .get(urlEmpresa('oportunidades/dashboard/resumen'))
      .set('Authorization', auth()).expect(200);
    expect(typeof dashboard.body).toBe('object');

    await request(app!.getHttpServer()).get(urlEmpresa('analisis-mercado'))
      .query({ fechaDesde: '2026-11-01', fechaHasta: '2026-11-22' })
      .set('Authorization', auth()).expect(403);
  });

  it('05 | comprueba catálogo de planes y cancelación de pago simulado', async () => {
    const catalogo = await request(app!.getHttpServer()).get(urlEmpresa('pagos/planes'))
      .set('Authorization', auth()).expect(200);
    expect(catalogo.body).toMatchObject({ ambiente: 'integracion', pagoReal: false });
    await request(app!.getHttpServer()).post(urlEmpresa('pagos/webpay-plus/iniciar'))
      .send({ plan: 'individual' }).expect(401);
    const pago = await iniciar('anulada');
    await request(app!.getHttpServer()).post(`${base}/pagos/transbank/webpay-plus/retorno`)
      .type('form').send({
        TBK_ORDEN_COMPRA: pago.orden.buyOrder,
        TBK_ID_SESION: pago.orden.sessionId,
      }).expect(303);
    const consulta = await request(app!.getHttpServer()).get(urlEmpresa(`pagos/${pago.pagoId}`))
      .set('Authorization', auth()).expect(200);
    expect(consulta.body.estado).toBe('anulada');
    expect(consulta.body.suscripcionActivada).toBe(false);
    const plan = await request(app!.getHttpServer()).get(`${base}/empresas/${empresaId}/plan`)
      .set('Authorization', auth()).expect(200);
    expect(plan.body.premiumVigente).toBe(false);
  });

  it('06 | rechaza un pago simulado sin activar Premium', async () => {
    const pago = await iniciar('rechazada');
    await request(app!.getHttpServer()).post(`${base}/pagos/transbank/webpay-plus/retorno`)
      .type('form').send({ token_ws: pago.tokenWs }).expect(303);
    const consulta = await request(app!.getHttpServer()).get(urlEmpresa(`pagos/${pago.pagoId}`))
      .set('Authorization', auth()).expect(200);
    expect(consulta.body.estado).toBe('rechazada');
    expect(consulta.body.suscripcionActivada).toBe(false);
    const plan = await request(app!.getHttpServer()).get(`${base}/empresas/${empresaId}/plan`)
      .set('Authorization', auth()).expect(200);
    expect(plan.body.premiumVigente).toBe(false);
  });

  it('07 | autoriza pago simulado, activa Premium e impide doble activación', async () => {
    const pago = await iniciar('autorizada');
    await request(app!.getHttpServer()).post(`${base}/pagos/transbank/webpay-plus/retorno`)
      .type('form').send({ token_ws: pago.tokenWs }).expect(303);
    const consulta = await request(app!.getHttpServer()).get(urlEmpresa(`pagos/${pago.pagoId}`))
      .set('Authorization', auth()).expect(200);
    expect(consulta.body).toMatchObject({
      estado: 'autorizada', pagoReal: false, suscripcionActivada: true,
      suscripcion: { plan: 'individual', estado: 'activa' },
    });
    const plan = await request(app!.getHttpServer()).get(`${base}/empresas/${empresaId}/plan`)
      .set('Authorization', auth()).expect(200);
    expect(plan.body).toMatchObject({ plan: 'individual', premiumVigente: true });
    const vigencia = consulta.body.suscripcion.vigenteHasta;
    await request(app!.getHttpServer()).post(`${base}/pagos/transbank/webpay-plus/retorno`)
      .type('form').send({ token_ws: pago.tokenWs }).expect(303);
    expect(simularTransbank.confirmar).toHaveBeenCalledTimes(2); // rechazo + autorización; no confirmación adicional
    const repetido = await request(app!.getHttpServer()).get(urlEmpresa(`pagos/${pago.pagoId}`))
      .set('Authorization', auth()).expect(200);
    expect(repetido.body.suscripcion.vigenteHasta).toBe(vigencia);
  });

  it('08 | permite Análisis de Mercado al adquirir Premium', async () => {
    const analisis = await request(app!.getHttpServer()).get(urlEmpresa('analisis-mercado'))
      .query({ fechaDesde: '2026-11-01', fechaHasta: '2026-11-22', alcance: 'mercado', moneda: 'CLP' })
      .set('Authorization', auth()).expect(200);
    expect(typeof analisis.body).toBe('object');
  });
});
