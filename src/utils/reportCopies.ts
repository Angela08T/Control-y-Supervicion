import type { Recipient } from '../types/report.types'

const personnel = {
  name: 'GEORGE JEFFERSON ACUÑA PAYANO',
  job: 'ENCARGADO DEL ÁREA DEL PERSONAL',
}

function normalize(value: string) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().replace(/\s+/g, ' ').toUpperCase()
}

export function reportCopies(copies: Recipient[], department?: string | null) {
  const selected = copies.filter(({ name, job }) =>
    normalize(name) !== normalize(personnel.name) && normalize(job || '') !== normalize(personnel.job))
  return department === 'SERENAZGO' ? [...selected, personnel] : selected
}
