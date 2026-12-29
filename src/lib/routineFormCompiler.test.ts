import source from '../components/RoutineForm.svelte?raw'
import { compile } from 'svelte/compiler'
import { expect, it } from 'vitest'

it('initializes a routine edit without accidentally capturing reactive props', () => {
  const filename = 'src/components/RoutineForm.svelte'
  const { warnings } = compile(source, { filename, generate: false })
  expect(warnings.filter(w => w.code === 'state_referenced_locally')).toEqual([])
})
