import json
import unittest
from harmony_delivery.device_inventory import inspect_bundles, launch_target, reconnect_once

class InventoryTest(unittest.TestCase):
    @staticmethod
    def packet(listing, details):
        return ('COURIER_INVENTORY_READY\nCOURIER_LIST_START\n' + listing + '\nCOURIER_LIST_END\n' +
                ''.join('COURIER_BUNDLE_START:' + b + '\n' + value + '\nCOURIER_BUNDLE_END:' + b + '\n' for b,value in details.items()))

    def test_one_round_trip_preserves_the_name_snapshot_and_details(self):
        calls=[]
        def run(args):
            calls.append(args)
            return self.packet('com.example.one\ncom.example.two', {b:json.dumps({'applicationInfo':{'bundleName':b,'versionCode':1,'versionName':'1.0.0'}}) for b in ['com.example.one','com.example.two']})
        result=inspect_bundles(['com.example.one','com.example.missing','com.example.two'],run)
        self.assertEqual([x['state'] for x in result['items']],['installed','absent','installed'])
        self.assertEqual(len(calls),1)
        self.assertTrue(calls[0][1].startswith('echo COURIER_INVENTORY_READY\n'))

    def test_failed_listing_and_truncated_details_never_invent_absence(self):
        broken=self.packet('com.example.one\ncom.example.two',{})
        self.assertEqual([x['state'] for x in inspect_bundles(['com.example.one','com.example.two'],lambda _:broken)['items']],['unknown','unknown'])
        denied=self.packet('permission denied',{})
        self.assertEqual(inspect_bundles(['com.example.one'],lambda _:denied)['items'][0]['state'],'unknown')
        self.assertFalse(inspect_bundles(['com.example.one'],lambda _:'permission denied')['available'])

    def test_reconnect_is_bounded_to_one_initial_probe_and_never_restarts_daemon(self):
        calls=[]
        def run(args):
            calls.append(args)
            if len(calls)==1:raise RuntimeError('offline')
            return 'COURIER_INVENTORY_READY'
        connects=[];guard=reconnect_once(run,lambda:connects.append('same configured endpoint'))
        self.assertEqual(guard(['shell','echo','COURIER_INVENTORY_READY']),'COURIER_INVENTORY_READY')
        self.assertEqual(len(connects),1)
        fail=reconnect_once(lambda _: (_ for _ in ()).throw(RuntimeError()),lambda:connects.append('retry'),pause=lambda _:None)
        for _ in range(2):
            with self.assertRaises(RuntimeError):fail(['shell','echo','COURIER_INVENTORY_READY'])
        self.assertEqual(connects.count('retry'),1)
        replies=iter(['', '', 'COURIER_INVENTORY_READY'])
        ready=reconnect_once(lambda _:next(replies),lambda:connects.append('pending-ready'),pause=lambda _:None)
        self.assertEqual(ready(['shell','echo','COURIER_INVENTORY_READY']),'COURIER_INVENTORY_READY')
    def test_installed_missing_and_unknown_are_separate(self):
        packet=self.packet('permission denied',{
            'com.example.yes':json.dumps({'applicationInfo':{'bundleName':'com.example.yes','versionCode':2,'versionName':'1.0.2'}}),
            'com.example.no':'error: bundle name com.example.no does not exist',
            'com.example.unknown':'permission denied'})
        result=inspect_bundles(['com.example.yes','com.example.no','com.example.unknown'],lambda _:packet)
        self.assertEqual([p['state'] for p in result['items']],['installed','absent','unknown'])

    def test_native_generic_missing_message_requires_successful_bundle_list(self):
        details={'com.example.missing':'error: failed to get information and the parameters may be wrong.'}
        self.assertEqual(inspect_bundles(['com.example.missing'],lambda _:self.packet('com.example.installed',details))['items'][0]['state'],'absent')
        self.assertEqual(inspect_bundles(['com.example.missing'],lambda _:self.packet('permission denied',details))['items'][0]['state'],'unknown')

    def test_launch_entry_comes_from_installed_module_instead_of_template_name(self):
        def dump(ability, registered=None): return json.dumps({'entryModuleName':'entry','hapModuleInfos':[{'name':'entry','bundleName':'com.example.h5','mainAbility':ability,'abilityInfos':[{'name':registered or ability,'type':1,'enabled':True,'visible':True,'skills':[{'actions':['ohos.want.action.home'],'entities':['entity.system.home']}]}]}]})
        self.assertEqual(launch_target(dump('Index'),'com.example.h5'), {'moduleName':'entry','abilityName':'Index'})
        self.assertEqual(launch_target(dump('EntryAbility'),'com.example.h5')['abilityName'], 'EntryAbility')
        self.assertEqual(launch_target(dump('bad; command'),'com.example.h5'), {})
        self.assertEqual(launch_target(dump('Index','WebAbility'),'com.example.h5')['abilityName'], 'WebAbility')

    def test_offline_never_claims_absence_and_input_cannot_be_shell(self):
        result = inspect_bundles(['com.example.yes'], lambda _: '')
        self.assertFalse(result['available']); self.assertEqual(result['items'], [])
        with self.assertRaises(ValueError): inspect_bundles(['bad; command'], lambda _: '')

if __name__ == '__main__': unittest.main()
