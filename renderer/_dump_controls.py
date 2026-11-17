import io, re, glob, os

files = ['DesktopWindowFrame.tsx','Sidebar.tsx','AppCloseGuard.tsx','MoCloudQuotaWidget.tsx',
         'MoCloudNotificationWidget.tsx','CloudServiceSwitch.tsx','CloudServiceSiteOnlyNotice.tsx',
         'MenuWindowPlaceholder.tsx','UserPreferencesMenu.tsx']
base = 'src/components/layout/'
for f in files:
    p = base + f
    s = io.open(p, encoding='utf-8').read()
    lines = s.split('\n')
    print('#' * 20, f, len(lines), 'lines')
    # imports of ui primitives
    for i, l in enumerate(lines, 1):
        if l.startswith('import') and ('components/ui' in l or 'lucide' in l or 'motion' in l):
            print(f'  IMP {i}: {l}')
    for m in re.finditer(r'<(button|input|select|textarea)\b', s):
        start = s.rfind('\n', 0, m.start()) + 1
        ln = s.count('\n', 0, m.start()) + 1
        if m.group(1) == 'button':
            end = s.find('</button>', m.end())
            end = (end + len('</button>')) if end != -1 else m.end() + 200
        else:
            end = s.find('/>', m.end())
            end = (end + 2) if end != -1 else m.end() + 200
        print(f'--- {f}:{ln}')
        print(s[start:end].rstrip())
