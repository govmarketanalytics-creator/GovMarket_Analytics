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

describe('Aislamiento entre empresas (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let jwtService: JwtService;
  let tokenSuperadministrador: string;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();

    dataSource = app.get(DataSource);
    jwtService = app.get(JwtService);

    tokenSuperadministrador = await jwtService.signAsync({
      sub: '00000000-0000-4000-8000-000000000020',
      email: 'superadmin-aislamiento@example.com',
      esSuperadministrador: true,
    });
  });

  afterAll(async () => {
    await app.close();
  });

  it('aísla empresas y aplica los permisos por rol', async () => {
    const empresaIds: string[] = [];
    const usuarioIds: string[] = [];
    const membresiaIds: string[] = [];

    const identificador = `${Date.now()}-${Math.random()
      .toString(36)
      .slice(2)}`;

    try {
      const empresaAResponse = await request(app.getHttpServer())
        .post('/api/v1/empresas')
        .set('Authorization', `Bearer ${tokenSuperadministrador}`)
        .send({
          rut: crearRutPrueba(),
          razonSocial: 'Empresa Temporal A SpA',
        })
        .expect(201);

      const empresaAId = empresaAResponse.body.id as string;
      empresaIds.push(empresaAId);

      const empresaBResponse = await request(app.getHttpServer())
        .post('/api/v1/empresas')
        .set('Authorization', `Bearer ${tokenSuperadministrador}`)
        .send({
          rut: crearRutPrueba(),
          razonSocial: 'Empresa Temporal B SpA',
        })
        .expect(201);

      const empresaBId = empresaBResponse.body.id as string;
      empresaIds.push(empresaBId);

      // Solo la empresa A dispone de Premium para probar el alta por su administrador.
      await dataSource.query(
        `INSERT INTO suscripciones_empresa
          (empresa_id, plan, estado, vigente_desde, vigente_hasta)
         VALUES ($1, 'empresa', 'activa', now() - interval '1 day', now() + interval '30 days')`,
        [empresaAId],
      );

      const usuarioAResponse = await request(app.getHttpServer())
        .post(`/api/v1/empresas/${empresaAId}/usuarios`)
        .set('Authorization', `Bearer ${tokenSuperadministrador}`)
        .send({
          email: `usuario-a-${identificador}@example.com`,
          password: 'ClaveTemporalEmpresaA-2026',
          nombres: 'Usuario',
          apellidoPaterno: 'EmpresaA',
          rol: 'administrador',
        })
        .expect(201);

      const usuarioAId = usuarioAResponse.body.usuario.id as string;
      usuarioIds.push(usuarioAId);
      membresiaIds.push(usuarioAResponse.body.membresia.id as string);

      const usuarioBResponse = await request(app.getHttpServer())
        .post(`/api/v1/empresas/${empresaBId}/usuarios`)
        .set('Authorization', `Bearer ${tokenSuperadministrador}`)
        .send({
          email: `usuario-b-${identificador}@example.com`,
          password: 'ClaveTemporalEmpresaB-2026',
          nombres: 'Usuario',
          apellidoPaterno: 'EmpresaB',
          rol: 'analista_comercial',
        })
        .expect(201);

      const usuarioBId = usuarioBResponse.body.usuario.id as string;
      usuarioIds.push(usuarioBId);
      membresiaIds.push(usuarioBResponse.body.membresia.id as string);

      const tokenUsuarioA = await jwtService.signAsync({
        sub: usuarioAId,
        email: usuarioAResponse.body.usuario.email as string,
        esSuperadministrador: false,
      });

      const tokenUsuarioB = await jwtService.signAsync({
        sub: usuarioBId,
        email: usuarioBResponse.body.usuario.email as string,
        esSuperadministrador: false,
      });

      await request(app.getHttpServer())
        .get(`/api/v1/empresas/${empresaAId}`)
        .set('Authorization', `Bearer ${tokenUsuarioA}`)
        .expect(200);

      await request(app.getHttpServer())
        .get(`/api/v1/empresas/${empresaBId}`)
        .set('Authorization', `Bearer ${tokenUsuarioA}`)
        .expect(403);

      await request(app.getHttpServer())
        .get(`/api/v1/empresas/${empresaBId}`)
        .set('Authorization', `Bearer ${tokenUsuarioB}`)
        .expect(200);

      await request(app.getHttpServer())
        .get(`/api/v1/empresas/${empresaAId}`)
        .set('Authorization', `Bearer ${tokenUsuarioB}`)
        .expect(403);

      const usuarioCreadoPorAdministrador = await request(app.getHttpServer())
        .post(`/api/v1/empresas/${empresaAId}/usuarios`)
        .set('Authorization', `Bearer ${tokenUsuarioA}`)
        .send({
          email: `usuario-c-${identificador}@example.com`,
          password: 'ClaveTemporalEmpresaC-2026',
          nombres: 'Usuario',
          apellidoPaterno: 'CreadoPorAdmin',
          rol: 'analista_comercial',
        })
        .expect(201);

      usuarioIds.push(usuarioCreadoPorAdministrador.body.usuario.id as string);
      membresiaIds.push(
        usuarioCreadoPorAdministrador.body.membresia.id as string,
      );

      await request(app.getHttpServer())
        .post(`/api/v1/empresas/${empresaBId}/usuarios`)
        .set('Authorization', `Bearer ${tokenUsuarioA}`)
        .send({
          email: `usuario-cruzado-${identificador}@example.com`,
          password: 'ClaveTemporalCruzada-2026',
          nombres: 'Usuario',
          apellidoPaterno: 'Cruzado',
          rol: 'analista_comercial',
        })
        .expect(403);

      await request(app.getHttpServer())
        .post(`/api/v1/empresas/${empresaBId}/usuarios`)
        .set('Authorization', `Bearer ${tokenUsuarioB}`)
        .send({
          email: `usuario-denegado-${identificador}@example.com`,
          password: 'ClaveTemporalDenegada-2026',
          nombres: 'Usuario',
          apellidoPaterno: 'Denegado',
          rol: 'analista_comercial',
        })
        .expect(403);
      const listadoEmpresaA = await request(app.getHttpServer())
        .get(`/api/v1/empresas/${empresaAId}/usuarios`)
        .set('Authorization', `Bearer ${tokenUsuarioA}`)
        .expect(200);

      expect(listadoEmpresaA.body).toHaveLength(2);

      for (const registro of listadoEmpresaA.body) {
        expect(registro.usuario).not.toHaveProperty('passwordHash');
        expect(registro.usuario).not.toHaveProperty('password_hash');
      }

      await request(app.getHttpServer())
        .get(`/api/v1/empresas/${empresaBId}/usuarios`)
        .set('Authorization', `Bearer ${tokenUsuarioA}`)
        .expect(403);

      await request(app.getHttpServer())
        .get(`/api/v1/empresas/${empresaBId}/usuarios`)
        .set('Authorization', `Bearer ${tokenUsuarioB}`)
        .expect(403);

      const listadoEmpresaB = await request(app.getHttpServer())
        .get(`/api/v1/empresas/${empresaBId}/usuarios`)
        .set('Authorization', `Bearer ${tokenSuperadministrador}`)
        .expect(200);

      expect(listadoEmpresaB.body).toHaveLength(1);
    } finally {
      for (const membresiaId of membresiaIds) {
        await dataSource
          .getRepository(MembresiaEmpresa)
          .delete({ id: membresiaId });
      }

      for (const usuarioId of usuarioIds) {
        await dataSource.getRepository(Usuario).delete({ id: usuarioId });
      }

      for (const empresaId of empresaIds) {
        await dataSource.getRepository(Empresa).delete({ id: empresaId });
      }
    }
  });
});
