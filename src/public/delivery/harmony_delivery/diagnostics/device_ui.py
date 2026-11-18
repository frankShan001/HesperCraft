"""Read-only inspection of the currently displayed Courier UI via SSH / hdc."""
import json
import argparse
import uuid

from ..ssh import connect, run

HDC = '/opt/command-line-tools/sdk/default/openharmony/toolchains/hdc'
HDC_TARGET = '127.0.0.1:7101'
BUNDLE_NAME = 'com.harmonyfactory.courier.firstconnect'
NAV_ITEMS = (('发现', 'nav-discover'), ('我的应用', 'nav-apps'),
             ('创作', 'nav-create'), ('我的', 'nav-settings'))
NAV_IDS = frozenset(element_id for _, element_id in NAV_ITEMS)
LEGACY_NAV_IDS = frozenset(('nav-tasks',))
KNOWN_NAV_IDS = NAV_IDS | LEGACY_NAV_IDS
ID_KEYS = frozenset(('id', 'resource-id', 'resourceid'))
LABEL_KEYS = frozenset(('accessibilitytext', 'accessibilityid', 'text'))


def _walk_nodes(layout):
    pending = [layout]
    while pending:
        node = pending.pop()
        if isinstance(node, dict):
            yield node
            pending.extend(value for value in node.values() if isinstance(value, (dict, list)))
        elif isinstance(node, list):
            pending.extend(node)


def is_courier_foreground(layout, bundle_name=BUNDLE_NAME):
    """Require the dump's top-level nodes to identify Courier as foreground."""
    if not isinstance(layout, dict):
        return False
    children = layout.get('children')
    if not isinstance(children, list) or not children:
        return False
    bundles = []
    for child in children:
        child_attrs = child.get('attributes') if isinstance(child, dict) else None
        bundle = child_attrs.get('bundleName') if isinstance(child_attrs, dict) else None
        if not isinstance(bundle, str) or not bundle:
            return False
        bundles.append(bundle)
    return all(bundle == bundle_name for bundle in bundles)


def _navigation_status(layout):
    """Match IDs to labels on the same node, keeping stale tab IDs visible."""
    valid = set()
    observed = set()
    expected_labels = {element_id: label for label, element_id in NAV_ITEMS}
    for node in _walk_nodes(layout):
        attrs = node.get('attributes')
        fields = dict(node)
        if isinstance(attrs, dict):
            fields.update(attrs)
        node_ids = {value for key, value in fields.items()
                    if key.lower() in ID_KEYS and isinstance(value, str) and value in KNOWN_NAV_IDS}
        labels = {value for key, value in fields.items()
                  if key.lower() in LABEL_KEYS and isinstance(value, str)}
        observed.update(node_ids)
        for element_id in node_ids & NAV_IDS:
            if expected_labels[element_id] in labels:
                valid.add(element_id)
    return valid, observed


def navigation_ids(layout):
    """Return current tab IDs only when their accessibility label is on that node."""
    valid, _observed = _navigation_status(layout)
    return valid


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--bundle', choices=(BUNDLE_NAME, 'com.harmonyfactory.courier.firstconnect'), default=BUNDLE_NAME)
    args = parser.parse_args(argv)
    client = None
    try:
        client = connect()
        # Connecting the configured local proxy does not restart the shared hdc service.
        run(client, 'timeout 20 %s tconn %s' % (HDC, HDC_TARGET), timeout=30)
        dump_path = '/data/local/tmp/courier-ui-check-%s.json' % uuid.uuid4().hex
        run(client, 'timeout 90 %s -t %s shell "uitest dumpLayout -p %s"' %
            (HDC, HDC_TARGET, dump_path), timeout=100)
        raw, _ = run(client, 'timeout 20 %s -t %s shell "cat %s"' %
                     (HDC, HDC_TARGET, dump_path), timeout=30)
        layout = json.loads(raw)
        if not is_courier_foreground(layout, args.bundle):
            print('UI 检查失败：当前前台应用未确认为快递员，请在设备前台打开快递员后重试。')
            return 1
        found, observed = _navigation_status(layout)
    except Exception:
        # Do not expose remote output, paths, connection details or UI text.
        print('UI 检查失败：无法读取当前界面，请检查代理连接并在设备前台打开快递员后重试。')
        return 1
    finally:
        if client is not None:
            try:
                client.close()
            except Exception:
                pass

    for label, element_id in NAV_ITEMS:
        print('%s导航：%s' % (label, '找到' if element_id in found else '未找到'))
    ok = found == NAV_IDS and observed == NAV_IDS
    print('当前快递员界面：%s' % ('找到' if ok else '未确认'))
    return 0 if ok else 1
