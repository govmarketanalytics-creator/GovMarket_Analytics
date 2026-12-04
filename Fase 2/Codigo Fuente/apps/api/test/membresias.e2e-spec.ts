import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { Empresa } from '../src/empresas/entities/empresa.entity';
import { MembresiaEmpresa } from '../src/membresias/entities/membresia-empresa.entity';
import { Usuario } from '../src/usuarios/entities/usuario.entity';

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

function crearRutPrueba(): string {
  const cuerpo = String(90000000 + Math.floor(Math.random() * 9999999));

  return `${cuerpo}-${calcularDigitoVerificador(cuerpo)}`;
}

describe('Empresas, membresías y contraseñas (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let tokenSuperadministrador: string;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();

    dataSource = app.get(DataSource);

    tokenSuperadministrador = await app.get(JwtService).signAsync({
      sub: '00000000-0000-4000-8000-000000000010',
      email: 'superadmin-integracion@example.com',
      esSuperadministrador: true,
    });
  });

  afterAll(async () => {
    await app.close();
  });

  it('crea un usuario, protege el hash y cambia su contraseña', async () => {
    let empresaId: string | undefined;
    let usuarioId: string | undefined;
    let membresiaId: string | undefined;

    const rut = crearRutPrueba();
    const email = `usuario-e2e-${Date.now()}@example.com`;
    const passwordInicial = 'ClaveTemporalE2E-2026';
    const passwordNueva = 'NuevaClaveSeguraE2E-2026';

    try {
      const empresaResponse = await request(app.getHttpServer())
        .post('/api/v1/empresas')
        .set('Authorization', `Bearer ${tokenSuperadministrador}`)
        .send({
          rut,
          razonSocial: 'Empresa Temporal E2E SpA',
          nombreFantasia: 'Empresa E2E',
        })
        .expect(201);

      empresaId = empresaResponse.body.id as string;

      const usuarioResponse = await request(app.getHttpServer())
        .post(`/api/v1/empresas/${empresaId}/usuarios`)
        .set('Authorization', `Bearer ${tokenSuperadministrador}`)
        .send({
          email,
          password: passwordInicial,
          nombres: 'Usuario',
          apellidoPaterno: 'Temporal',
          rol: 'administrador',
        })
        .expect(201);

      usuarioId = usuarioResponse.body.usuario.id as string;
      membresiaId = usuarioResponse.body.membresia.id as string;

      expect(usuarioResponse.body.usuario.email).toBe(email);
      expect(usuarioResponse.body.membresia.empresaId).toBe(empresaId);
      expect(usuarioResponse.body.membresia.rol).toBe('administrador');
      expect(usuarioResponse.body.usuario).not.toHaveProperty('passwordHash');
      expect(usuarioResponse.body.usuario).not.toHaveProperty('password_hash');

      const passwordRowsIniciales = await dataSource.query<
        { password_hash: string }[]
      >('SELECT password_hash FROM usuarios WHERE id = $1', [usuarioId]);

      expect(passwordRowsIniciales).toHaveLength(1);
      expect(
        passwordRowsIniciales[0].password_hash.startsWith('$argon2id$'),
      ).toBe(true);

      const hashInicial = passwordRowsIniciales[0].password_hash;

      const loginInicial = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({
          email,
          password: passwordInicial,
        })
        .expect(200);

      const tokenUsuario = loginInicial.body.accessToken as string;

      await request(app.getHttpServer())
        .patch('/api/v1/auth/change-password')
        .set('Authorization', `Bearer ${tokenUsuario}`)
        .send({
          passwordActual: 'ClaveActualIncorrecta-2026',
          passwordNueva,
          confirmarPasswordNueva: passwordNueva,
        })
        .expect(401);

      await request(app.getHttpServer())
        .patch('/api/v1/auth/change-password')
        .set('Authorization', `Bearer ${tokenUsuario}`)
        .send({
          passwordActual: passwordInicial,
          passwordNueva,
          confirmarPasswordNueva: 'ConfirmacionDiferente-2026',
        })
        .expect(400);

      const cambioResponse = await request(app.getHttpServer())
        .patch('/api/v1/auth/change-password')
        .set('Authorization', `Bearer ${tokenUsuario}`)
        .send({
          passwordActual: passwordInicial,
          passwordNueva,
          confirmarPasswordNueva: passwordNueva,
        })
        .expect(200);

      expect(cambioResponse.body).toMatchObject({
        message: 'Contraseña actualizada correctamente',
      });

      await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({
          email,
          password: passwordInicial,
        })
        .expect(401);

      await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({
          email,
          password: passwordNueva,
        })
        .expect(200);

      const passwordRowsActualizadas = await dataSource.query<
        { password_hash: string }[]
      >('SELECT password_hash FROM usuarios WHERE id = $1', [usuarioId]);

      expect(passwordRowsActualizadas).toHaveLength(1);
      expect(
        passwordRowsActualizadas[0].password_hash.startsWith('$argon2id$'),
      ).toBe(true);
      expect(passwordRowsActualizadas[0].password_hash).not.toBe(hashInicial);

      await request(app.getHttpServer())
        .post(`/api/v1/empresas/${empresaId}/usuarios`)
        .set('Authorization', `Bearer ${tokenSuperadministrador}`)
        .send({
          email,
          password: 'OtraClaveTemporal-2026',
          nombres: 'Usuario',
          apellidoPaterno: 'Duplicado',
          rol: 'analista_comercial',
        })
        .expect(409);
    } finally {
      if (membresiaId) {
        await dataSource
          .getRepository(MembresiaEmpresa)
          .delete({ id: membresiaId });
      }

      if (usuarioId) {
        await dataSource.getRepository(Usuario).delete({ id: usuarioId });
      }

      if (empresaId) {
        await dataSource.getRepository(Empresa).delete({ id: empresaId });
      }
    }
  });
});
