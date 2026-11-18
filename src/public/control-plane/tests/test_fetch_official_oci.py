import importlib.util
import hashlib
import json
from pathlib import Path
import tarfile
import tempfile
import unittest
spec=importlib.util.spec_from_file_location('fetch_oci',Path(__file__).resolve().parents[1]/'scripts/fetch-official-oci.py');subject=importlib.util.module_from_spec(spec);spec.loader.exec_module(subject)
def sha(b):return 'sha256:'+hashlib.sha256(b).hexdigest()
class Response:
 def __init__(self,b):self.content=b
 def raise_for_status(self):pass
 def json(self):return json.loads(self.content)
 def __enter__(self):return self
 def __exit__(self,*a):pass
 def iter_content(self,chunk_size):yield self.content
class Fake:
 def __init__(self,config,layer,manifest):self.blobs={sha(config):config,sha(layer):layer};self.manifest=manifest
 def get(self,url,**kw):
  if url==subject.AUTH:return Response(b'{"token":"private-test-token"}')
  if '/manifests/' in url:return Response(self.manifest)
  return Response(self.blobs[url.rsplit('/',1)[-1]])
class FetchTests(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup);self.dir=Path(self.tmp.name)
  self.config=b'{"os":"linux","architecture":"amd64"}';self.layer=b'layer-data'
  desc=lambda b,t:{'mediaType':t,'digest':sha(b),'size':len(b)}
  m={'schemaVersion':2,'mediaType':subject.MANIFEST_TYPES[0],'config':desc(self.config,'application/vnd.oci.image.config.v1+json'),'layers':[desc(self.layer,subject.LAYER_TYPES[0])]}
  self.raw=json.dumps(m,separators=(',',':')).encode();self.fake=Fake(self.config,self.layer,self.raw)
 def test_verified_archive_and_image_id(self):
  out=subject.fetch(sha(self.raw),'amd64',self.dir,self.fake)
  self.assertEqual(out['runtime']['imageId'],sha(self.config));self.assertEqual(out['runtime']['sha256'],subject.hash_file(self.dir/'ai-runtime.oci.tar'))
  with tarfile.open(self.dir/'ai-runtime.oci.tar') as tar:self.assertIn('blobs/sha256/'+sha(self.layer)[7:],tar.getnames())
 def test_manifest_blob_and_platform_mismatch_fail_closed(self):
  with self.assertRaisesRegex(ValueError,'E_OCI_MANIFEST_HASH'):subject.fetch('sha256:'+'0'*64,'amd64',self.dir,self.fake)
  self.fake.blobs[sha(self.layer)]=b'bad'
  with self.assertRaisesRegex(ValueError,'E_OCI_BLOB_HASH'):subject.fetch(sha(self.raw),'amd64',self.dir,self.fake)
 def test_nonempty_output_rejected(self):
  (self.dir/'existing').write_text('keep')
  with self.assertRaisesRegex(ValueError,'E_OCI_OUTPUT'):subject.fetch(sha(self.raw),'amd64',self.dir,self.fake)
if __name__=='__main__':unittest.main()

