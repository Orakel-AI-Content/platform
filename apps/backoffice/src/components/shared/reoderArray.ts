// Ecme v1.3.10 (e5f9a1d): src/utils/reoderArray.ts
// Sem mudança além dos tipos explícitos do retorno; o nome (com o erro de grafia) é o do template.
const reoderArray = <T>(list: T[], startIndex: number, endIndex: number): T[] => {
  const result = Array.from(list);
  const [removed] = result.splice(startIndex, 1);
  if (removed === undefined) return result;
  result.splice(endIndex, 0, removed);
  return result;
};

export default reoderArray;
