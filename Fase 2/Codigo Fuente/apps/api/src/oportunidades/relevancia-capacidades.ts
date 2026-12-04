/**
 * GovMarket Analytics / MATCH-08
 * Relevancia comercial explicable (reglas deterministas, no IA predictiva).
 *
 * El porcentaje de este componente mide SOLO calidad de evidencias de
 * capacidades; no mide cumplimiento de bases ni probabilidad de adjudicacion.
 */
export type CampoEvidencia =
  | 'titulo'
  | 'item_producto'
  | 'item_descripcion'
  | 'item_categoria'
  | 'descripcion';

export interface ItemParaRelevancia {
  nombreProducto?: string | null;
  descripcion?: string | null;
  categoria?: string | null;
}

export interface FuenteParaRelevancia {
  nombre?: string | null;
  descripcion?: string | null;
  items?: ItemParaRelevancia[] | null;
}

export interface EvidenciaCapacidad {
  terminoPerfil: string;
  expresionCoincidente: string;
  campo: CampoEvidencia;
  calidad: number;
  nivel: 'alta' | 'media' | 'baja';
}

export interface ResultadoRelevanciaCapacidades {
  porcentaje: number;
  coincidencias: string[];
  evidencias: EvidenciaCapacidad[];
}

function normalizar(texto: string | null | undefined): string {
  return (texto ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function nivel(calidad: number): EvidenciaCapacidad['nivel'] {
  if (calidad >= 90) return 'alta';
  if (calidad >= 60) return 'media';
  return 'baja';
}

/**
 * Devuelve la MEJOR evidencia entre rubros alternativos: ampliar el perfil no
 * penaliza las coincidencias anteriores (regresion BUS-05).
 *
 * Titulo/producto pesan mas que descripcion. Una categoria extensa con solo
 * una palabra generica NO acredita capacidad plena. Multiples expresiones
 * coincidentes en una misma categoria aportan mayor confianza.
 */
export function evaluarRelevanciaCapacidades(
  terminosPerfil: string[],
  expandir: (termino: string) => string[],
  fuente: FuenteParaRelevancia,
): ResultadoRelevanciaCapacidades {
  return prepararRelevanciaCapacidades(terminosPerfil, expandir)(fuente);
}

export type EvaluadorRelevanciaCapacidades = (fuente: FuenteParaRelevancia) => ResultadoRelevanciaCapacidades;

/** Las reglas del perfil se preparan una vez para todas las fichas del lote.
 * Se conservan orden de evidencias, empates, alternativas y pesos de MATCH-08. */
export function prepararRelevanciaCapacidades(
  terminosPerfil: string[],
  expandir: (termino: string) => string[],
): EvaluadorRelevanciaCapacidades {
  const vistos = new Set<string>();
  const reglas = terminosPerfil.flatMap((terminoPerfil) => {
    const clave = normalizar(terminoPerfil);
    if (!clave || vistos.has(clave)) return [];
    vistos.add(clave);
    const expresiones = [...new Set(expandir(terminoPerfil).map(normalizar).filter(Boolean))];
    if (!expresiones.length) expresiones.push(clave);
    return [{ terminoPerfil, clave: ` ${clave} `,
      expresiones: expresiones.sort((a, b) => b.length - a.length)
        .map((texto) => ({ texto, patron: ` ${texto} ` })),
    }];
  });
  return (fuente) => evaluarPreparada(reglas, fuente);
}

function evaluarPreparada(
  reglas: Array<{ terminoPerfil: string; clave: string; expresiones: Array<{ texto: string; patron: string }> }>,
  fuente: FuenteParaRelevancia,
): ResultadoRelevanciaCapacidades {
  // Cada campo se normaliza y delimita una vez, en lugar de reconstruirlo
  // para cada alias de cada capacidad del perfil.
  const campoNormalizado = (valor: string | null | undefined) => {
    const texto = normalizar(valor);
    return texto ? ` ${texto} ` : '';
  };
  const items = fuente.items ?? [];
  const campos: Array<{campo: CampoEvidencia; texto: string; base: number}> = [
    { campo: 'titulo', texto: campoNormalizado(fuente.nombre), base: 100 },
    ...items.map((i) => ({ campo: 'item_producto' as const, texto: campoNormalizado(i.nombreProducto), base: 100 })),
    ...items.map((i) => ({ campo: 'item_descripcion' as const, texto: campoNormalizado(i.descripcion), base: 75 })),
    ...items.map((i) => ({ campo: 'item_categoria' as const, texto: campoNormalizado(i.categoria), base: 30 })),
    { campo: 'descripcion', texto: campoNormalizado(fuente.descripcion), base: 25 },
  ];

  const evidencias: EvidenciaCapacidad[] = [];
  const coincidencias: string[] = [];
  for (const { terminoPerfil, clave, expresiones } of reglas) {
    let mejor: EvidenciaCapacidad | null = null;
    for (const item of campos) {
      if (!item.texto) continue;
      let primera: string | null = null;
      let cantidad = 0;
      for (const expresion of expresiones) {
        if (!item.texto.includes(expresion.patron)) continue;
        primera ??= expresion.texto;
        cantidad += 1;
        if (item.campo !== 'item_categoria' || cantidad >= 2) break;
      }
      if (primera === null) continue;

      let calidad = item.base;
      if (item.campo === 'item_categoria') {
        // Una categoria con multiples alias de un mismo rubro da evidencia
        // mas consistente que una sola palabra como "salud" o "seguridad".
        calidad = cantidad >= 2 || item.texto.includes(clave) ? 90 : 30;
      }
      const actual: EvidenciaCapacidad = {
        terminoPerfil,
        expresionCoincidente: primera,
        campo: item.campo,
        calidad,
        nivel: nivel(calidad),
      };
      if (!mejor || actual.calidad > mejor.calidad) mejor = actual;
      if (mejor.calidad === 100) break;
    }
    if (mejor) {
      coincidencias.push(terminoPerfil);
      evidencias.push(mejor);
    }
  }

  return {
    porcentaje: evidencias.reduce((maximo, evidencia) => Math.max(maximo, evidencia.calidad), 0),
    coincidencias,
    evidencias,
  };
}
