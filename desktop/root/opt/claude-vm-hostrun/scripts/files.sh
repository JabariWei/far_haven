# Bash / zsh 共用。远端随调用打包，无需在宿主机安装脚本。
# 以父目录为稳定的锁对象（rename 会换掉文件 inode），在锁内完成读、改、写。
# edit_file 文件 write 内容 [模式] | block 开始 结束 正文 | remove 开始 结束
#                 | set 类型 名字 [路径] | del 类型 名字
edit_file() {
  perl - "$@" <<'PERL'
use strict;
use warnings;
use Fcntl qw(:flock);
use File::Temp qw(tempfile);

my ($file, $op, @args) = @ARGV;
my ($dir) = $file =~ m{^(.+)/[^/]+$} or die "Invalid filename\n";
open my $lock, "<", $dir or die "$dir: $!";
flock($lock, LOCK_EX) or die "lock $dir: $!";
my $exists = -e $file;
die "Cannot stat $file: $!" if !$exists && !$!{ENOENT};
my $old = "";
if ($exists) {
    die "Not a regular file: $file\n" unless -f $file;
    open my $in, "<", $file or die "$file: $!";
    while (1) {
        my $n = read($in, my $buf, 65536);
        defined $n or die "read $file: $!";
        last unless $n;
        $old .= $buf;
    }
    close $in or die "$file: $!";
}
my ($new, $mode) = ("", 0600);
if ($op eq "write") {
    $new = $args[0];
    $mode = oct($args[1]) if defined $args[1];
} elsif ($op eq "block" || $op eq "remove") {
    my ($begin, $end, $body) = @args;
    my $block = $op eq "remove" ? "" : "$begin\n$body\n$end\n";
    my $state = 0;
    for my $line (split /(?<=\n)/, $old) {
        if ($line =~ /^\Q$begin\E\r?\n?\z/) {
            die "$file: duplicate or reversed $begin\n" unless $state == 0;
            $state = 1;
            $new .= $block;
        } elsif ($line =~ /^\Q$end\E\r?\n?\z/) {
            die "$file: unexpected $end\n" unless $state == 1;
            $state = 2;
        } elsif ($state != 1) {
            $new .= $line;
        }
    }
    die "$file: missing $end\n" if $state == 1;
    if (!$state && $op eq "block") {
        $new .= "\n" if length($new) && $new !~ /\n\z/;
        $new .= $block;
    }
    exit 0 if $op eq "remove" && $old eq $new;
    $mode = (stat $file)[2] & 0777 if $op eq "remove";
} elsif ($op eq "set" || $op eq "del") {
    my ($kind, $name, $path) = @args;
    die "Invalid manifest entry\n" unless $kind =~ /\A(?:skill|shim)\z/
        && $name =~ /\A[a-zA-Z0-9_+.-]+\z/ && $name !~ /^[.-]/;
    $new = join "", grep { !/^\Q$kind $name\E(?: |\r?\n?\z)/ } split /(?<=\n)/, $old;
    if ($op eq "set") {
        $new .= "\n" if length($new) && $new !~ /\n\z/;
        $new .= "$kind $name";
        if ($kind eq "skill") {
            die "Invalid skill path\n" unless defined $path && $path =~ m{\A/[^\r\n]+\z};
            $new .= " $path";
        }
        $new .= "\n";
    }
} else {
    die "Invalid operation: $op\n";
}
die "Refusing to replace symlink: $file\n" if -l $file;
exit 0 if $exists && $old eq $new && ((stat $file)[2] & 0777) == $mode;
my ($out, $tmp) = tempfile(".hostrun-XXXXXXXX", DIR => $dir, UNLINK => 1);
print {$out} $new or die "write $tmp: $!";
close $out or die "close $tmp: $!";
chmod $mode, $tmp or die "chmod $tmp: $!";
rename $tmp, $file or die "rename $file: $!";
PERL
}
