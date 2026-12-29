# Start of the egress proxy: squid never runs without refusing the connection's own public address. Behind most routers, that
# address leads back to the local network (services the router exposes, sometimes the router itself), like the private ones.
# Two public services are asked for it over HTTPS, certificate checked. Every valid address either of them gives is refused,
# and stays refused until the container ends: a wrong answer adds a refusal and removes none, and two connections that take
# turns are both covered. No answer at all: squid is not started and the question is asked again; later on, what is known is kept.
# No address is ever printed (a log is easily pasted in a public place), only what happens.
use strict;
use warnings;
no warnings 'exec';   # what follows a failed exec is meant
use POSIX ':sys_wait_h';
$| = 1;

my ($rules, $config) = ('/etc/squid/egress.conf', '/tmp/egress.conf');
my @services = (
  ['www.cloudflare.com', '/cdn-cgi/trace', qr/^ip=(\S+)\r?$/m],
  ['checkip.amazonaws.com', '/', qr/^(\S+)\s*\z/],
);
my $period = $ENV{HOME_PERIOD} || 120;   # seconds between two questions; the variable is for tests/egress-test.sh
my %known;                               # addresses refused so far
my %silent;                              # services whose last answer was not valid
my ($squid, $asking, $stopping, $told) = (0, 0, 0, 0);

# Stop asked (docker stop), possibly in the middle of a question.
$SIG{TERM} = $SIG{INT} = sub {
  $stopping = 1;
  kill 'KILL', $asking if $asking;
  kill 'TERM', $squid if $squid;
};

# A public IPv4 address, written in full. The private ranges are already refused; one given as an answer is a false answer.
sub public_address {
  my ($ip) = @_;
  my $byte = qr/(0|[1-9]\d?|1\d\d|2[0-4]\d|25[0-5])/;
  my ($first, $second, $third) = $ip =~ /\A$byte\.$byte\.$byte\.$byte\z/ or return 0;
  return !($first == 0 || $first == 10 || $first == 127 || $first >= 224 || ($first == 100 && $second >= 64 && $second <= 127) || ($first == 169 && $second == 254)
    || ($first == 172 && $second >= 16 && $second <= 31) || ($first == 192 && $second == 168)
    || ($first == 192 && $second == 0 && ($third == 0 || $third == 2)) || ($first == 198 && $second == 51 && $third == 100) || ($first == 203 && $second == 0 && $third == 113)
    || ($first == 198 && ($second == 18 || $second == 19)));
}

# The address one service gives, or nothing. openssl is the only HTTPS client of the image.
sub ask {
  my ($host, $path, $pattern) = @{ $_[0] };
  my $answer = '';
  pipe(my $from, my $to) or return;
  $asking = open(my $out, '-|') // return;
  if (!$asking) {
    close $to;
    open STDIN, '<&', $from;
    open STDERR, '>', '/dev/null';
    $SIG{TERM} = $SIG{INT} = 'DEFAULT';
    exec 'openssl', 's_client', '-4', '-quiet', '-verify_quiet', '-connect', "$host:443", '-servername', $host,
      '-verify_hostname', $host, '-verify_return_error', '-CAfile', '/etc/ssl/certs/ca-certificates.crt';
    POSIX::_exit(1);
  }
  close $from;
  {
    local $SIG{PIPE} = 'IGNORE';
    local $SIG{ALRM} = sub { kill 'KILL', $asking };
    alarm 5;
    syswrite $to, "GET $path HTTP/1.0\r\nHost: $host\r\nConnection: close\r\n\r\n";   # the pipe stays open: openssl ends with the server
    while (length $answer < 65536 && sysread $out, my $part, 4096) { $answer .= $part }
    kill 'KILL', $asking;
    alarm 0;
  }
  close $to;
  close $out;
  $asking = 0;
  my ($head, $body) = split /\r?\n\r?\n/, $answer, 2;
  return unless defined $body && $head =~ m{\AHTTP/1\.[01] 200 } && $body =~ $pattern;
  my $ip = $1;
  return public_address($ip) ? $ip : undef;
}

# Asks both services; true when an address is new.
sub learn {
  my $new = 0;
  for my $service (@services) {
    return 0 if $stopping;
    my $ip = ask($service);
    if (defined $ip) { $new = 1 unless $known{$ip}++ }
    my $was = $silent{ $service->[0] } // 0;
    $silent{ $service->[0] } = defined $ip ? 0 : 1;
    next if $stopping || $was == $silent{ $service->[0] };
    print "public address: ", (defined $ip ? "$service->[0] answers again\n" : "no valid answer from $service->[0]\n");
  }
  return $new;
}

# The rules of the image, and the addresses known. Replaced in one step: squid never reads half a file.
sub write_config {
  open my $in, '<', $rules or die "$rules: $!\n";
  open my $out, '>', "$config.new" or die "$config.new: $!\n";
  print {$out} <$in>, map { "acl home_addresses dst $_\n" } sort keys %known;
  close $out or die "$config.new: $!\n";
  rename "$config.new", $config or die "$config: $!\n";
}

while (1) {
  my $new = learn();
  last if $stopping;
  if ($new) {
    write_config();
    if ($squid) {
      kill 'HUP', $squid;   # rules read again, open tunnels kept
      print "public address changed: the new one is refused too from now on\n";
    }
  }
  if (!$squid && %known) {
    my $pid = fork // die "fork: $!\n";
    if (!$pid) {
      $SIG{TERM} = $SIG{INT} = 'DEFAULT';
      POSIX::_exit(0) if $stopping;   # stop asked before the line above
      exec '/usr/sbin/squid-gnutls', '-N', '-f', $config;
      POSIX::_exit(1);
    }
    $squid = $pid;
    print "public address known and refused: proxy started\n";
  }
  print "public address unknown: proxy not started, trying again\n" if !$squid && !$told++;
  for (1 .. 2 * ($squid ? $period : 5)) {   # half-seconds counted, not read on a clock that may be set back
    last if $stopping;
    if ($squid && waitpid($squid, WNOHANG) == $squid) {
      print "squid ended by itself: stopping (restarted by Docker)\n";
      exit 1;
    }
    select undef, undef, undef, 0.5;
  }
}
if ($squid) {
  kill 'TERM', $squid;   # again: the first one may have come before squid was known here
  waitpid $squid, 0;
}
exit 0;
