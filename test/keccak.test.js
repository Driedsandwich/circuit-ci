'use strict';
const test=require('node:test'); const assert=require('node:assert/strict');
const {selector}=require('../src/keccak');
test('Ethereum selector vectors',()=>{
 assert.equal(selector('transfer(address,uint256)'),'0xa9059cbb');
 assert.equal(selector('eval(uint256,bytes)'),'0x934d06ea');
});
