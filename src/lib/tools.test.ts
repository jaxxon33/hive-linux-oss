import {describe,it,expect} from 'vitest'
import {reactionGroups} from './tools'
describe('message reaction groups',()=>{
 it('counts each actor once, preserves my selection, and excludes other messages and harness activity',()=>{
  const items=[{eventId:'one',pubkey:'me',emoji:'👍'},{eventId:'one',pubkey:'me',emoji:'👍'},{eventId:'one',pubkey:'agent',emoji:'👍'},{eventId:'two',pubkey:'agent',emoji:'❤️'},{eventId:'one',pubkey:'agent',emoji:'💬'}]
  expect(reactionGroups(items,'one','me')).toEqual([{emoji:'👍',count:2,mine:true}])
 })
 it('supports legacy plus reactions and readers without a saved identity',()=>{
  expect(reactionGroups([{eventId:'one',pubkey:'agent',emoji:''}],'one',null)).toEqual([{emoji:'+',count:1,mine:false}])
 })
})
