import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

from harmony_delivery.signing.agc_crypto import ensure_material, material_key, encrypt_password, decrypt_password, _rename_noreplace, identity_lock
from harmony_delivery.signing.agc_http import AGCError


@unittest.skipUnless(sys.platform.startswith('linux'), 'node-only material requires Linux UID/mode verification')
class AGCMaterialTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name);self.target=self.root/'crypto'
        # WSL 1 returns EINVAL for renameat2(RENAME_NOREPLACE). Emulate only
        # this syscall in an isolated test directory; production never falls back.
        if 'microsoft' in os.uname().release.lower():
            def publish(source,target):
                if target.exists(): raise AGCError('E_SIGNING_MATERIAL_UNCERTAIN')
                os.rename(source,target)
            substitute=patch('harmony_delivery.signing.agc_crypto._rename_noreplace',side_effect=publish)
            substitute.start();self.addCleanup(substitute.stop)

    def test_new_material_is_private_reusable_and_decryptable(self):
        ensure_material(self.target,self.root)
        before={str(p.relative_to(self.target)):p.read_bytes() for p in self.target.rglob('*') if p.is_file()}
        self.assertEqual(len(before),5)
        for base,dirs,files in os.walk(self.target):
            self.assertEqual(Path(base).stat().st_mode & 0o777,0o700)
            for file in files: self.assertEqual((Path(base)/file).stat().st_mode & 0o777,0o600)
        self.assertEqual(decrypt_password(material_key(self.target),encrypt_password(material_key(self.target),'test-password')),'test-password')
        ensure_material(self.target,self.root)
        self.assertEqual(before,{str(p.relative_to(self.target)):p.read_bytes() for p in self.target.rglob('*') if p.is_file()})

    def test_incomplete_or_insecure_material_is_never_replaced(self):
        self.target.mkdir(mode=0o700);(self.target/'unrecognized').write_bytes(b'keep')
        with self.assertRaises(AGCError): ensure_material(self.target,self.root)
        self.assertEqual((self.target/'unrecognized').read_bytes(),b'keep')
        (self.target/'unrecognized').unlink();self.target.rmdir()
        ensure_material(self.target,self.root)
        file=self.target/'material/fd/a/data';before=file.read_bytes();file.chmod(0o644)
        with self.assertRaises(AGCError): ensure_material(self.target,self.root)
        self.assertEqual(file.read_bytes(),before);self.assertEqual(file.stat().st_mode & 0o777,0o644)

    def test_missing_node_material_with_existing_app_is_never_regenerated(self):
        (self.root/'app-0123456789abcdef').mkdir()
        with self.assertRaises(AGCError) as error: ensure_material(self.target,self.root)
        self.assertEqual(error.exception.code,'E_SIGNING_MATERIAL_UNCERTAIN');self.assertFalse(self.target.exists())

    def test_incomplete_stage_or_lock_blocks_recovery(self):
        stage=self.root/'.crypto-stage-dead';stage.mkdir()
        with self.assertRaises(AGCError) as error: ensure_material(self.target,self.root)
        self.assertEqual(error.exception.code,'E_SIGNING_MATERIAL_UNCERTAIN');self.assertTrue(stage.exists())
        stage.rmdir()
        with identity_lock(self.root/'.crypto-init.lock','E_SIGNING_MATERIAL_BUSY'):
            with self.assertRaises(AGCError) as error: ensure_material(self.target,self.root)
            self.assertEqual(error.exception.code,'E_SIGNING_MATERIAL_BUSY')
        ensure_material(self.target,self.root)

    def test_material_path_is_scoped_to_private_root(self):
        with self.assertRaises(AGCError): ensure_material(self.root/'other',self.root)
        self.assertFalse((self.root/'other').exists())

    @unittest.skipIf('microsoft' in os.uname().release.lower() if hasattr(os,'uname') else True,
                     'WSL 1 lacks renameat2 flags; native Linux required')
    def test_native_rename_noreplace_keeps_existing_target(self):
        source=self.root/'source';target=self.root/'target';source.mkdir();target.mkdir()
        (source/'owned').write_text('source');(target/'owned').write_text('target')
        with self.assertRaises(AGCError): _rename_noreplace(source,target)
        self.assertEqual((source/'owned').read_text(),'source');self.assertEqual((target/'owned').read_text(),'target')
        (target/'owned').unlink();target.rmdir();_rename_noreplace(source,target)
        self.assertFalse(source.exists());self.assertEqual((target/'owned').read_text(),'source')

    def test_links_and_unknown_root_permissions_are_rejected_without_replacement(self):
        ensure_material(self.target,self.root)
        item=self.target/'material/fd/a/data';original=item.read_bytes();linked=self.root/'fixture-link'
        item.rename(linked);item.symlink_to(linked)
        with self.assertRaises(AGCError): ensure_material(self.target,self.root)
        self.assertEqual(linked.read_bytes(),original);self.assertTrue(item.is_symlink())
        item.unlink();linked.rename(item)
        item.chmod(0o600);self.root.chmod(0o755)
        with self.assertRaises(AGCError): ensure_material(self.target,self.root)
        self.assertEqual(item.read_bytes(),original);self.assertEqual(self.root.stat().st_mode & 0o777,0o755)


if __name__=='__main__': unittest.main()
