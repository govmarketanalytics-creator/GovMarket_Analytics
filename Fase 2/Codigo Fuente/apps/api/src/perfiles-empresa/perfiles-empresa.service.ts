import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { GuardarPerfilEmpresaDto } from './dto/guardar-perfil-empresa.dto';
import { PerfilEmpresa } from './entities/perfil-empresa.entity';

@Injectable()
export class PerfilesEmpresaService {
  constructor(
    @InjectRepository(PerfilEmpresa)
    private readonly perfilesRepository: Repository<PerfilEmpresa>,
  ) {}

  async guardar(empresaId: string, datos: GuardarPerfilEmpresaDto) {
    const perfilExistente = await this.perfilesRepository.findOne({
      where: {
        empresaId,
      },
    });

    const valores = {
      empresaId,
      palabrasClave: datos.palabrasClave,
      codigosCategoria: datos.codigosCategoria,
      regiones: datos.regiones,
      montoMinimo:
        datos.montoMinimo === null ? null : String(datos.montoMinimo),
      montoMaximo:
        datos.montoMaximo === null ? null : String(datos.montoMaximo),
      incluirSinMonto: datos.incluirSinMonto,
      puntajeMinimoAlerta: String(datos.puntajeMinimoAlerta),
      activo: datos.activo,
    };

    const perfil = perfilExistente
      ? this.perfilesRepository.merge(perfilExistente, valores)
      : this.perfilesRepository.create(valores);

    const perfilGuardado = await this.perfilesRepository.save(perfil);

    return this.mapearPerfil(perfilGuardado);
  }

  async obtener(empresaId: string) {
    const perfil = await this.perfilesRepository.findOne({
      where: {
        empresaId,
      },
    });

    if (!perfil) {
      throw new NotFoundException(
        'La empresa todavía no tiene un perfil de oportunidades',
      );
    }

    return this.mapearPerfil(perfil);
  }

  private mapearPerfil(perfil: PerfilEmpresa) {
    return {
      id: perfil.id,
      empresaId: perfil.empresaId,
      palabrasClave: perfil.palabrasClave ?? [],
      etiquetasCapacidades: perfil.etiquetasCapacidades ?? [],
      codigosCategoria: perfil.codigosCategoria ?? [],
      regiones: perfil.regiones ?? [],
      montoMinimo:
        perfil.montoMinimo === null ? null : Number(perfil.montoMinimo),
      montoMaximo:
        perfil.montoMaximo === null ? null : Number(perfil.montoMaximo),
      incluirSinMonto: perfil.incluirSinMonto,
      tiposOportunidad: perfil.tiposOportunidad ?? [],
      frecuenciaAlertas: perfil.frecuenciaAlertas,
      puntajeMinimoAlerta: Number(perfil.puntajeMinimoAlerta),
      activo: perfil.activo,
      creadoEn: perfil.creadoEn.toISOString(),
      actualizadoEn: perfil.actualizadoEn.toISOString(),
    };
  }
}
