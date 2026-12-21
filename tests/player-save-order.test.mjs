import {installMemoryPersistence} from '../public/player/adapters.mjs';
import {testSaveOrder} from '../player-kit/packages/player/test/renpy-save-order.test.mjs';

testSaveOrder('site', installMemoryPersistence);
